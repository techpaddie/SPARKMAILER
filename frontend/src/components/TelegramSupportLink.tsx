import TelegramIcon from './TelegramIcon';
import { usePublicSupport } from '../hooks/usePublicSupport';

type Props = {
  variant?: 'card' | 'inline' | 'compact';
  className?: string;
  labelClassName?: string;
};

export default function TelegramSupportLink({ variant = 'card', className = '', labelClassName = '' }: Props) {
  const { data } = usePublicSupport();
  const url = data?.telegramSupportUrl;
  const handle = data?.telegramHandle;

  if (!url) return null;

  if (variant === 'compact') {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className={`telegram-support-compact ${className}`}
        title="Telegram support"
      >
        <TelegramIcon size={18} />
        <span className={`truncate ${labelClassName}`}>Telegram</span>
      </a>
    );
  }

  if (variant === 'inline') {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className={`inline-flex items-center gap-2 text-cyan-300 hover:text-cyan-200 transition-colors ${className}`}
      >
        <TelegramIcon size={16} />
        {handle ? `@${handle}` : 'Telegram support'}
      </a>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className={`telegram-support-card ${className}`}
    >
      <span className="telegram-support-icon">
        <TelegramIcon size={22} />
      </span>
      <span className="min-w-0 text-left">
        <span className="block text-sm font-semibold text-neutral-100">Need help with payment?</span>
        <span className="block text-xs text-neutral-400 mt-0.5">
          Message support on Telegram{handle ? ` · @${handle}` : ''}
        </span>
      </span>
      <span className="ml-auto text-xs font-medium text-cyan-300 shrink-0">Open chat</span>
    </a>
  );
}
