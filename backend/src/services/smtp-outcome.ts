import { extractNodemailerSmtpMeta } from '../utils/nodemailer-error-meta';

export type SmtpFailureKind = 'hard-bounce' | 'soft-bounce' | 'failure';

export type SmtpFailureOutcome = {
  kind: SmtpFailureKind;
  responseCode: number | null;
  message: string;
  /** When false, another attempt will not change the result. */
  retry: boolean;
};

function responseCodeFrom(err: unknown, message: string, explicit: number | null): number | null {
  if (explicit != null) return explicit;
  const match = message.match(/\b([45]\d{2})\b/);
  return match ? parseInt(match[1]!, 10) : null;
}

/**
 * Classify an SMTP send failure from the receiving server's response.
 * Hard bounces are permanent recipient rejects. Soft bounces are temporary recipient rejects.
 * Everything else is a send failure (auth, network, policy) and does not suppress the recipient.
 */
export function classifySmtpFailure(err: unknown): SmtpFailureOutcome {
  const meta = extractNodemailerSmtpMeta(err);
  const message = meta.message || 'SMTP send failed';
  const lower = message.toLowerCase();
  const code = responseCodeFrom(err, message, meta.responseCode);

  const senderRejected = /sender address rejected|from address rejected|mail from rejected/.test(lower);
  const authFailure =
    meta.code === 'EAUTH' ||
    /\b535\b/.test(message) ||
    /authentication failed|invalid login|not allowed to authenticate|badcredentials|username and password not accepted/.test(lower);
  const authRateLimit = /too many auth commands|too many.*login|login.*rate limit|authentication.*rate/.test(lower);

  if (authFailure || authRateLimit) {
    return { kind: 'failure', responseCode: code, message, retry: authRateLimit && !authFailure };
  }

  const policyBlock =
    /relay access denied|unable to relay|relay not permitted|not permitted to relay|blacklist|spamhaus|blocked using|policy rejection|message rejected as spam|spam detected/.test(
      lower
    );
  const badRecipient =
    /user unknown|no such user|mailbox unavailable|mailbox not found|mailbox does not exist|invalid recipient|address rejected|recipient address rejected|recipient rejected|does not exist|undeliverable|account disabled|account has been disabled/.test(
      lower
    );

  if (senderRejected || (policyBlock && !badRecipient)) {
    const temporary = code != null && code >= 400 && code < 500;
    return { kind: 'failure', responseCode: code, message, retry: temporary };
  }

  if (meta.code === 'EENVELOPE' || badRecipient) {
    const temporary = code != null && code >= 400 && code < 500;
    if (temporary) return { kind: 'soft-bounce', responseCode: code, message, retry: true };
    return { kind: 'hard-bounce', responseCode: code, message, retry: false };
  }

  if (code != null && code >= 500 && code < 600) {
    const duringRecipient = !meta.command || meta.command === 'RCPT';
    if (duringRecipient && (code === 550 || code === 551 || code === 552 || code === 553)) {
      return { kind: 'hard-bounce', responseCode: code, message, retry: false };
    }
    return { kind: 'failure', responseCode: code, message, retry: false };
  }

  if (code != null && code >= 400 && code < 500) {
    return { kind: 'soft-bounce', responseCode: code, message, retry: true };
  }

  const network = /timeout|econnreset|econnrefused|etimedout|esocket|econnection|greeting never received|socket closed|connection closed/.test(
    `${lower} ${String(meta.code ?? '').toLowerCase()}`
  );
  return { kind: 'failure', responseCode: code, message, retry: network };
}

/**
 * The SMTP account itself is refusing more mail (quota, rate, or a daily cap).
 * This follows the server, not the recipient, and must not mark that server unhealthy.
 */
export function isSmtpAccountSendLimit(err: unknown): boolean {
  const meta = extractNodemailerSmtpMeta(err);
  const message = `${meta.message}\n${meta.response ?? ''}`.toLowerCase();
  if (/mailbox full|mailbox is full|user is over quota|recipient.*quota|over quota.*mailbox|storage quota/.test(message)) {
    return false;
  }
  return /sending limit|send limit|message limit|rate limit|rate limited|ratelimit|too many messages|too many emails|too many mails|too many recipients|daily limit|daily user sending|hourly limit|messages per hour|messages per day|outbound quota|sender quota|account quota|quota exceeded|sending quota|throttl|exceeded the maximum|limit exceeded|thread limit|unusual rate|exceeded (its |the |your )?(sending |message |daily |hourly )?limit/.test(
    message
  );
}
