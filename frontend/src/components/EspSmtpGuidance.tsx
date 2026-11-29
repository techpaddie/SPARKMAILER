import Icon from './Icon';

export default function EspSmtpGuidance() {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-surface-800/40 p-5 space-y-5 text-sm text-neutral-300 leading-relaxed">
      <div>
        <h4 className="font-heading font-semibold text-neutral-100 mb-2 flex items-center gap-2">
          <Icon name="send" size={18} className="text-primary-400/80" />
          Sending
        </h4>
        <ul className="list-disc list-inside space-y-1.5 text-neutral-400">
          <li>SparkMailer sends through the SMTP servers you add. Campaign “Accepted” means the receiving server took the message during that SMTP conversation.</li>
          <li>A permanent recipient reject is stored as a bounce and that address is added to the suppression list.</li>
          <li>Auth, network, and policy errors are stored as failures. Those addresses are not suppressed.</li>
        </ul>
      </div>

      <div>
        <h4 className="font-heading font-semibold text-neutral-100 mb-2 flex items-center gap-2">
          <Icon name="track_changes" size={18} className="text-primary-400/80" />
          Tracking inside SparkMailer
        </h4>
        <ul className="list-disc list-inside space-y-1.5 text-neutral-400">
          <li>Every message includes an unsubscribe link and a spam-report link. Using either one suppresses that recipient.</li>
          <li>Opens and clicks are recorded when the recipient loads the tracking image or follows a rewritten link.</li>
          <li>A later bounce that arrives only as a separate bounce email, after the server already accepted the message, is not visible from SMTP alone.</li>
        </ul>
      </div>
    </div>
  );
}
