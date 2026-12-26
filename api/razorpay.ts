import {
  createRazorpayOrder,
  verifyPaymentSignature,
  fetchRazorpayPayment,
  verifyWebhookSignature,
  type PlanPeriod,
  type PaymentCurrency,
} from './_lib/razorpay.ts';
import { getRazorpayKeyId } from './_lib/env.ts';
import { adminClient } from './_lib/supabase.ts';
import { invalidatePublicPageCache } from './_lib/db-handlers.ts';
import {
  activateOrRenewSubscription,
  processWebhookEvent,
  recordCheckoutPending,
} from './_lib/billingService.ts';
import { resolveVerifiedWebRequestActor } from './_lib/clerkAuth.ts';
import { dbGetProfile, dbVerifyOwnership } from './_lib/azureSql.ts';

export const dynamic = 'force-dynamic';

export async function handleCreateOrder(request: Request): Promise<Response> {
  try {
    const actor = await resolveVerifiedWebRequestActor(request);
    if (!actor.authenticated || !actor.userId) {
      return Response.json(
        { error: actor.error || 'unauthorized', message: 'Authentication required to start checkout' },
        { status: 401 }
      );
    }

    let body: any = {};
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: 'invalid_json', message: 'Invalid JSON payload' },
        { status: 400 }
      );
    }

    const period: PlanPeriod = body.period === 'yearly' ? 'yearly' : 'monthly';
    const currency: PaymentCurrency = body.currency === 'USD' ? 'USD' : 'INR';
    const verifiedEmail = actor.emailVerified ? actor.email || undefined : undefined;
    const rawUsername = typeof body.username === 'string'
      ? body.username.replace(/^@+/, '').toLowerCase().trim()
      : '';

    let verifiedUsername: string | undefined = rawUsername || undefined;
    if (rawUsername) {
      const existing = await dbGetProfile(rawUsername);
      if (existing) {
        const authorized = await dbVerifyOwnership(rawUsername, actor.userId, verifiedEmail || null);
        if (!authorized) {
          return Response.json(
            { error: 'forbidden', message: 'You are not authorized to start checkout for this page' },
            { status: 403 }
          );
        }
      }
    } else {
      verifiedUsername = undefined;
    }

    const order = await createRazorpayOrder({
      period,
      currency,
      userId: actor.userId,
      username: verifiedUsername,
      email: verifiedEmail,
    });

    try {
      const recorded = await recordCheckoutPending({
        username: verifiedUsername,
        userId: actor.userId,
        email: verifiedEmail,
        period,
        currency,
        orderId: order.id,
        amountMinor: order.amount,
      });
      if (recorded.username) {
        invalidatePublicPageCache(recorded.username);
      }
    } catch (trackErr) {
      console.warn('Unable to record checkout_pending state:', trackErr);
    }

    return Response.json(
      {
        ok: true,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: getRazorpayKeyId(),
        plan: 'pro',
        period,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error: any) {
    console.error('Razorpay create-order error:', error);
    return Response.json(
      {
        error: 'order_creation_failed',
        message: error?.message || 'Failed to create payment order',
      },
      { status: 500 }
    );
  }
}

export async function handleVerifyPayment(request: Request): Promise<Response> {
  try {
    const actor = await resolveVerifiedWebRequestActor(request);
    if (!actor.authenticated || !actor.userId) {
      return Response.json(
        { error: actor.error || 'unauthorized', message: 'Authentication required to verify payment' },
        { status: 401 }
      );
    }

    let body: any = {};
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: 'invalid_json', message: 'Invalid JSON payload' },
        { status: 400 }
      );
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      period: rawPeriod,
      currency: rawCurrency,
      username,
    } = body;

    const verifiedEmail = actor.emailVerified ? actor.email || undefined : undefined;
    const rawUsername = typeof username === 'string'
      ? username.replace(/^@+/, '').toLowerCase().trim()
      : '';
    if (rawUsername) {
      const existing = await dbGetProfile(rawUsername);
      if (existing) {
        const authorized = await dbVerifyOwnership(rawUsername, actor.userId, verifiedEmail || null);
        if (!authorized) {
          return Response.json(
            { error: 'forbidden', message: 'You are not authorized to verify payment for this page' },
            { status: 403 }
          );
        }
      }
    }

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return Response.json(
        {
          error: 'missing_params',
          message: 'Missing required Razorpay payment verification parameters',
        },
        { status: 400 }
      );
    }

    // 1. Verify cryptographic HMAC-SHA256 signature
    const isValidSignature = verifyPaymentSignature(
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    );

    if (!isValidSignature) {
      console.warn('Tampered payment signature detected for order:', razorpay_order_id);
      return Response.json(
        {
          error: 'invalid_signature',
          message: 'Payment verification failed: invalid signature',
        },
        { status: 400 }
      );
    }

    // 2. Fetch payment details from Razorpay to confirm capture & order association
    const payment = await fetchRazorpayPayment(razorpay_payment_id);
    if (payment) {
      if (payment.order_id && payment.order_id !== razorpay_order_id) {
        return Response.json(
          {
            error: 'order_mismatch',
            message: 'Payment does not belong to the given order',
          },
          { status: 400 }
        );
      }

      const noteUserId = typeof payment?.notes?.userId === 'string' ? payment.notes.userId.trim() : '';
      if (noteUserId && noteUserId !== actor.userId) {
        return Response.json(
          {
            error: 'order_owner_mismatch',
            message: 'Payment order does not belong to the signed-in account',
          },
          { status: 403 }
        );
      }

      if (payment.status !== 'captured' && payment.status !== 'authorized') {
        return Response.json(
          {
            error: 'payment_not_successful',
            message: `Payment status is ${payment.status}, expected captured`,
          },
          { status: 400 }
        );
      }
    }

    const period: PlanPeriod = rawPeriod === 'yearly' ? 'yearly' : 'monthly';
    const currency: PaymentCurrency =
      String(rawCurrency || payment?.currency || '').toUpperCase() === 'USD' ? 'USD' : 'INR';

    // 3. Persist Pro plan, verified invoice & billing history atomically
    const activated = await activateOrRenewSubscription({
      username: rawUsername || undefined,
      userId: actor.userId,
      email: verifiedEmail,
      period,
      currency,
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      paymentEntity: payment,
      actor: 'user',
    });

    if (activated.username) {
      invalidatePublicPageCache(activated.username);
    }

    // 4. Update database profile if Supabase is connected
    const supabase = adminClient();
    if (supabase && (actor.userId || rawUsername)) {
      try {
        let query = supabase.from('profiles').update({
          plan: 'pro',
        });

        query = query.eq('user_id', actor.userId);
        if (rawUsername) {
          query = query.eq('username', rawUsername);
        }

        const { error: dbError } = await query;
        if (dbError) {
          console.error('Failed to update profile to pro in db:', dbError);
        }
      } catch (err) {
        console.error('Error updating db profile:', err);
      }
    }

    return Response.json(
      {
        ok: true,
        verified: true,
        plan: activated.plan,
        planSource: activated.planSource,
        lifecycleState: activated.lifecycleState,
        period,
        subscribedAt: activated.subscription.startedAt || new Date().toISOString(),
        expiresAt: activated.subscription.currentPeriodEnd,
        paymentId: razorpay_payment_id,
        orderId: razorpay_order_id,
        subscription: activated.subscription,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error: any) {
    console.error('Razorpay verify-payment error:', error);
    return Response.json(
      {
        error: 'verification_failed',
        message: error?.message || 'Verification failed due to an internal error',
      },
      { status: 500 }
    );
  }
}

export async function handleWebhook(request: Request): Promise<Response> {
  try {
    const rawBody = await request.text();
    const signature = request.headers.get('x-razorpay-signature');
    const eventIdHeader = request.headers.get('x-razorpay-event-id');

    const isValid = verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      console.warn('Invalid or missing Razorpay webhook signature');
      return Response.json(
        { error: 'invalid_signature' },
        { status: 400 }
      );
    }

    let event: any = {};
    try {
      event = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: 'invalid_json' }, { status: 400 });
    }

    const result = await processWebhookEvent({
      event,
      eventIdHeader,
    });

    if (result.username) {
      invalidatePublicPageCache(result.username);
    }

    const eventType = result.eventType;
    if (
      !result.deduplicated &&
      (eventType === 'payment.captured' || eventType === 'order.paid' || eventType === 'subscription.charged')
    ) {
      const notes =
        event?.payload?.payment?.entity?.notes ||
        event?.payload?.order?.entity?.notes ||
        event?.payload?.subscription?.entity?.notes ||
        {};
      const userId = notes?.userId;
      const cleanUname = notes?.username
        ? String(notes.username).replace(/^@+/, '').toLowerCase().trim()
        : '';
      const supabase = adminClient();
      if (supabase && (userId || cleanUname)) {
        let query = supabase.from('profiles').update({ plan: 'pro' });
        if (userId) query = query.eq('user_id', userId);
        else if (cleanUname) query = query.eq('username', cleanUname);
        await query;
      }
    }

    return Response.json(
      {
        received: true,
        eventType: result.eventType,
        eventId: result.eventId,
        deduplicated: result.deduplicated,
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error('Razorpay webhook error:', err);
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const action = (
    url.searchParams.get('action') ||
    url.pathname.split('/').pop() ||
    ''
  ).toLowerCase();

  if (action === 'create-order') {
    return handleCreateOrder(request);
  }
  if (action === 'verify-payment') {
    return handleVerifyPayment(request);
  }
  if (action === 'webhook') {
    return handleWebhook(request);
  }

  return Response.json(
    { error: 'unknown_action', message: `Unknown Razorpay action: ${action}` },
    { status: 404 }
  );
}

export default async function handler(req: any, res?: any): Promise<Response | void> {
  if (req instanceof Request || (req && typeof req.text === 'function' && !res)) {
    return POST(req);
  }

  try {
    const protocol = (req.headers && req.headers['x-forwarded-proto']) || 'https';
    const host = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'iveo.site';
    const url = `${protocol}://${host}${req.url || '/'}`;

    let body: any = undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      body =
        req.rawBody !== undefined
          ? req.rawBody
          : typeof req.body === 'object'
            ? JSON.stringify(req.body)
            : req.body;
    }

    const headers = new Headers();
    if (req.headers) {
      for (const [key, value] of Object.entries(req.headers)) {
        if (value) {
          if (Array.isArray(value)) {
            value.forEach((v) => headers.append(key, v));
          } else {
            headers.set(key, String(value));
          }
        }
      }
    }

    const webRequest = new Request(url, {
      method: req.method || 'POST',
      headers,
      body,
    });

    const webResponse = await POST(webRequest);

    if (res && typeof res.status === 'function') {
      res.status(webResponse.status);
      webResponse.headers.forEach((val: string, key: string) => {
        res.setHeader(key, val);
      });
      const text = await webResponse.text();
      return res.send(text);
    }

    return webResponse;
  } catch (err: any) {
    if (res && typeof res.status === 'function') {
      return res.status(500).json({ error: 'internal_error', message: err?.message });
    }
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
}
