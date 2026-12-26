import React, { useState } from 'react';
import { Check, Copy, Globe, Image as ImageIcon } from 'lucide-react';

interface SearchPreviewProps {
  username: string;
  displayName?: string | null;
  title: string;
  description: string;
  canonicalUrl: string;
  ogImageSrc: string;
  hideFromSearch?: boolean;
  onCopyUrl?: () => void;
  compact?: boolean;
}

export const SearchPreview: React.FC<SearchPreviewProps> = ({
  username,
  displayName,
  title,
  description,
  canonicalUrl,
  ogImageSrc,
  hideFromSearch = false,
  onCopyUrl,
  compact = false,
}) => {
  const [mode, setMode] = useState<'google' | 'social'>('google');
  const [imgState, setImgState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (onCopyUrl) {
      onCopyUrl();
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(canonicalUrl).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const displayHandle = username ? `@${username.replace(/^@+/, '')}` : '@yourname';
  const fallbackInitial = (displayName || username || 'I').trim().charAt(0).toUpperCase();
  const displayDomain = canonicalUrl.replace(/^https?:\/\//, '');

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-4 border-b border-divider"
          role="tablist"
          aria-label="Preview format"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'google'}
            onClick={() => setMode('google')}
            className={`pb-2 text-[12.5px] font-medium transition-colors cursor-pointer border-b-2 -mb-px focus-visible:outline-2 focus-visible:outline-ink ${
              mode === 'google'
                ? 'border-ink text-ink'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            Google Search
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'social'}
            onClick={() => setMode('social')}
            className={`pb-2 text-[12.5px] font-medium transition-colors cursor-pointer border-b-2 -mb-px focus-visible:outline-2 focus-visible:outline-ink ${
              mode === 'social'
                ? 'border-ink text-ink'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            Social card
          </button>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-ink transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ink rounded px-1.5 py-1"
          title="Copy canonical URL"
        >
          {copied ? <Check size={13} className="text-emerald-700" /> : <Copy size={13} />}
          <span>{copied ? 'Copied' : 'Copy URL'}</span>
        </button>
      </div>

      {mode === 'google' ? (
        <div
          className={`rounded-xl bg-surface-2/60 ${compact ? 'p-4' : 'p-5'} transition-opacity ${
            hideFromSearch ? 'opacity-65' : ''
          }`}
        >
          <div className="flex items-center gap-2 text-[12px] text-muted">
            <span className="w-5 h-5 rounded-full bg-surface flex items-center justify-center shrink-0">
              <Globe size={11} className="text-ink" />
            </span>
            <span className="truncate font-normal text-ink/80">{displayDomain}</span>
          </div>
          <p className="mt-1.5 text-[17px] leading-[1.35] font-medium text-[#1a0dab] break-words">
            {title}
          </p>
          <p className="mt-1 text-[13px] leading-[1.5] text-[#4d5156] line-clamp-2 break-words">
            {description}
          </p>
          {hideFromSearch && (
            <p className="mt-2.5 text-[12px] text-amber-700 font-medium">
              Hidden from search engines — this snippet will not appear in Google.
            </p>
          )}
        </div>
      ) : (
        <div className="rounded-xl bg-surface-2/60 overflow-hidden">
          <div className="relative w-full aspect-[1200/630] bg-surface-2 overflow-hidden flex items-center justify-center">
            <img
              key={ogImageSrc}
              src={ogImageSrc}
              alt={`Share card preview for ${displayHandle}`}
              onLoad={() => setImgState('loaded')}
              onError={() => setImgState('error')}
              className={`w-full h-full object-cover transition-opacity duration-200 ${
                imgState === 'loaded' ? 'opacity-100' : 'opacity-0'
              }`}
            />
            {imgState !== 'loaded' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-br from-[#f8f8f6] to-[#ededeb]">
                <div className="w-12 h-12 rounded-full bg-ink text-white flex items-center justify-center text-[18px] font-semibold">
                  {fallbackInitial}
                </div>
                <p className="mt-3 text-[16px] font-semibold text-ink truncate max-w-full">
                  {displayName || displayHandle}
                </p>
                <p className="text-[12.5px] font-mono text-muted">{displayHandle}</p>
                {imgState === 'error' && (
                  <span className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted">
                    <ImageIcon size={11} />
                    Live card preview loads after publish
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="px-4 py-3 flex flex-col gap-0.5 bg-surface/80 border-t border-divider">
            <span className="text-[11px] font-mono text-muted truncate">iveo.site</span>
            <p className="text-[14px] font-semibold text-ink truncate">{title}</p>
            <p className="text-[12.5px] text-muted line-clamp-1">{description}</p>
          </div>
        </div>
      )}
    </div>
  );
};
