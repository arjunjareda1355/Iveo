import { SITE_LOGO_SRC } from '../components/ui/Logo';

export const IVEO_LOGO_DATA_URI = SITE_LOGO_SRC;
export const IVIO_LOGO_DATA_URI = SITE_LOGO_SRC;

export const iveoAppearance = {
  variables: {
    colorPrimary: '#0A0A0A',
    colorPrimaryForeground: '#FFFFFF',
    colorBackground: '#FAFAFA',
    colorForeground: '#0A0A0A',
    colorMuted: '#F5F5F5',
    colorMutedForeground: '#6B7280',
    colorInput: '#FFFFFF',
    colorInputForeground: '#0A0A0A',
    colorBorder: '#E5E7EB',
    colorNeutral: '#0A0A0A',
    colorDanger: '#B3261E',
    colorSuccess: '#047857',
    colorWarning: '#92400E',
    colorRing: '#0A0A0A',
    colorShadow: 'transparent',
    borderRadius: '0.625rem',
    fontFamily: "'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    fontFamilyButtons: "'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    fontSize: '0.9375rem',
  },
  options: {
    logoImageUrl: SITE_LOGO_SRC,
    logoPlacement: 'none' as const,
    logoLinkUrl: '/',
    socialButtonsPlacement: 'top' as const,
    socialButtonsVariant: 'iconButton' as const,
    elevation: 'flush' as const,
    showOptionalFields: false,
    unsafe_disableDevelopmentModeWarnings: true,
  },
  elements: {
    rootBox: {
      width: '100%',
    },
    cardBox: {
      width: '100%',
      border: 'none',
      boxShadow: 'none',
      borderRadius: 0,
      backgroundColor: 'transparent',
    },
    card: {
      width: '100%',
      border: 'none',
      boxShadow: 'none',
      borderRadius: 0,
      backgroundColor: 'transparent',
      padding: 0,
      gap: '1.25rem',
    },
    modalContent: {
      borderRadius: '16px',
      border: '1px solid #E5E7EB',
      boxShadow: '0 24px 48px -12px rgba(10, 10, 10, 0.14)',
    },
    header: {
      textAlign: 'left',
      alignItems: 'flex-start',
      gap: '0.375rem',
    },
    headerTitle: {
      fontWeight: 500,
      letterSpacing: '-0.03em',
      fontSize: '1.75rem',
      lineHeight: '1.15',
      color: '#0A0A0A',
      textAlign: 'left',
    },
    headerSubtitle: {
      fontSize: '0.9375rem',
      lineHeight: '1.5',
      color: '#6B7280',
      textAlign: 'left',
    },
    main: {
      gap: '1.125rem',
    },
    formButtonPrimary: {
      backgroundColor: '#0A0A0A',
      color: '#FFFFFF',
      textTransform: 'none',
      fontWeight: 500,
      fontSize: '0.9375rem',
      minHeight: '44px',
      borderRadius: '10px',
      boxShadow: 'none',
      '&:hover': {
        backgroundColor: '#262626',
      },
    },
    formButtonReset: {
      textTransform: 'none',
      fontWeight: 500,
      minHeight: '44px',
      borderRadius: '10px',
      color: '#0A0A0A',
    },
    socialButtons: {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '0.625rem',
      width: '100%',
    },
    socialButtonsBlockButton: {
      backgroundColor: '#FFFFFF',
      border: '1px solid #D1D5DB',
      height: '42px',
      minHeight: '42px',
      borderRadius: '10px',
      boxShadow: '0 1px 2px rgba(10, 10, 10, 0.04)',
      color: '#0A0A0A',
      padding: '0 12px',
      '&:hover': {
        backgroundColor: '#F5F5F5',
        borderColor: '#A3A3A3',
      },
    },
    socialButtonsIconButton: {
      backgroundColor: '#FFFFFF',
      border: '1px solid #D1D5DB',
      height: '42px',
      minHeight: '42px',
      borderRadius: '10px',
      boxShadow: '0 1px 2px rgba(10, 10, 10, 0.04)',
      padding: '0 12px',
      '&:hover': {
        backgroundColor: '#F5F5F5',
        borderColor: '#A3A3A3',
      },
    },
    socialButtonsProviderIcon: {
      width: '18px',
      height: '18px',
    },
    dividerLine: {
      backgroundColor: '#E5E7EB',
    },
    dividerText: {
      color: '#8F8F8F',
      fontSize: '0.8125rem',
    },
    formFieldLabel: {
      fontSize: '0.875rem',
      fontWeight: 500,
      color: '#0A0A0A',
    },
    formFieldInput: {
      minHeight: '44px',
      borderRadius: '10px',
      borderColor: '#D1D5DB',
      backgroundColor: '#FFFFFF',
      color: '#0A0A0A',
      fontSize: '0.9375rem',
      boxShadow: 'none',
      '&:focus': {
        borderColor: '#0A0A0A',
        boxShadow: '0 0 0 3px rgba(10, 10, 10, 0.08)',
      },
    },
    formFieldAction: {
      color: '#0A0A0A',
      fontSize: '0.8125rem',
      fontWeight: 500,
    },
    footer: {
      background: 'transparent',
      backgroundColor: 'transparent',
      borderTop: '1px solid #EEF0F2',
      marginTop: '0.5rem',
      paddingTop: '1rem',
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
    },
    footerAction: {
      justifyContent: 'flex-start',
      padding: 0,
    },
    footerActionText: {
      color: '#6B7280',
      fontSize: '0.875rem',
    },
    footerActionLink: {
      color: '#0A0A0A',
      fontWeight: 500,
      fontSize: '0.875rem',
      textDecoration: 'underline',
      textUnderlineOffset: '3px',
    },
    footerPages: {
      display: 'none',
    },
    identityPreview: {
      borderRadius: '10px',
      border: '1px solid #E5E7EB',
      backgroundColor: '#FFFFFF',
    },
    otpCodeFieldInput: {
      borderRadius: '10px',
      borderColor: '#D1D5DB',
      backgroundColor: '#FFFFFF',
    },
    alert: {
      borderRadius: '10px',
    },
    badge: {
      borderRadius: '6px',
      fontSize: '0.75rem',
      fontWeight: 500,
    },
  },
};

export const iveoClerkLocalization = {
  signIn: {
    start: {
      title: 'Welcome back',
      subtitle: 'Sign in to manage your iveo page, links and analytics.',
      actionText: 'New to iveo?',
      actionLink: 'Create an account',
    },
  },
  signUp: {
    start: {
      title: 'Create your page',
      subtitle: 'One calm space for everything you share. Free to start.',
      actionText: 'Already have a page?',
      actionLink: 'Log in',
    },
  },
};

// Backward-compatible alias
export const ivioAppearance = iveoAppearance;
