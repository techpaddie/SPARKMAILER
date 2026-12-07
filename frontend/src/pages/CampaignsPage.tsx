import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';
import Icon from '../components/Icon';
import { ScrollableListRegion } from '../components/ScrollableListRegion';
import type { DashboardOutletContext } from '../layouts/DashboardLayout';
import {
  htmlToPlainText,
  isOfficeHtml,
  isRichHtml,
  looksLikeHtml,
  plainTextFromClipboard,
  plainTextToEmailHtml,
  sanitizeEmailHtml,
} from '../utils/emailBody';

const CAMPAIGN_PAGE_SIZE = 50;

type CampaignMetadata = {
  htmlContent?: string;
  bodyFormat?: 'text' | 'html';
  replyTo?: string;
  attachments?: { filename: string; contentType: string; content?: string }[];
  pauseReason?: string;
  pauseDetail?: string;
  limitSmtpServerId?: string;
};

/** Campaign row from GET /campaigns (list). */
type CampaignListItem = {
  id: string;
  name: string;
  subject: string;
  status: string;
  sentCount: number;
  totalRecipients: number;
  acceptedCount?: number;
  failedCount?: number;
  bouncedCount?: number;
  skippedCount?: number;
  pendingCount?: number;
  processedCount?: number;
  remainingCount?: number;
  openedCount?: number;
  clickedCount?: number;
  list?: { name: string };
  scheduledAt?: string | null;
  metadata?: CampaignMetadata | null;
};

type CampaignDetail = {
  id: string;
  name: string;
  subject: string;
  status: string;
  scheduledAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  sentCount: number;
  totalRecipients: number;
  acceptedCount?: number;
  failedCount?: number;
  bouncedCount?: number;
  skippedCount?: number;
  pendingCount?: number;
  processedCount?: number;
  remainingCount?: number;
  openedCount?: number;
  clickedCount?: number;
  metadata?: CampaignMetadata | null;
  list?: { id: string; name: string; contactCount: number } | null;
  template?: { id: string; name: string; htmlContent: string } | null;
  recipientStatusCounts?: Record<string, number>;
};

function campaignFigures(c: {
  sentCount: number;
  totalRecipients: number;
  acceptedCount?: number;
  failedCount?: number;
  bouncedCount?: number;
  skippedCount?: number;
  pendingCount?: number;
  processedCount?: number;
  openedCount?: number;
  clickedCount?: number;
}) {
  const accepted = c.acceptedCount ?? c.sentCount;
  const failed = c.failedCount ?? 0;
  const bounced = c.bouncedCount ?? 0;
  const skipped = c.skippedCount ?? 0;
  const processed = c.processedCount ?? accepted + failed + bounced + skipped;
  const pending = c.pendingCount ?? Math.max(0, c.totalRecipients - processed);
  const opened = c.openedCount ?? 0;
  const clicked = c.clickedCount ?? 0;
  const pct = c.totalRecipients > 0 ? (processed / c.totalRecipients) * 100 : 0;
  return { accepted, failed, bounced, skipped, pending, processed, opened, clicked, pct };
}

type CliLine = {
  id: number;
  text: string;
  type: 'cmd' | 'info' | 'ok' | 'warn' | 'error' | 'blank';
};

/** TanStack Query v4: refetchInterval fn receives (data, query). */
const POLL_MS_LIST = 750;
const POLL_MS_DETAIL = 500;

function pollIntervalCampaignList(data: unknown): number | false {
  if (!Array.isArray(data)) return false;
  if (data.some((c: { status: string }) => c.status === 'QUEUED' || c.status === 'SENDING')) return POLL_MS_LIST;
  if (data.some((c: { status: string; scheduledAt?: string | null }) => c.status === 'PAUSED' || isScheduledDraft(c))) return 15000;
  return false;
}

function pollIntervalCampaignDetail(data: unknown): number | false {
  const d = data as CampaignDetail | undefined;
  if (!d) return false;
  return d.status === 'QUEUED' || d.status === 'SENDING' ? POLL_MS_DETAIL : false;
}

function isScheduledDraft(c: { status: string; scheduledAt?: string | null }) {
  return c.status === 'DRAFT' && !!c.scheduledAt && new Date(c.scheduledAt).getTime() > Date.now();
}

function campaignStatusLabel(c: { status: string; scheduledAt?: string | null }) {
  return isScheduledDraft(c) ? 'SCHEDULED' : c.status;
}

type CampaignSmtpUsage = {
  id: string;
  name: string;
  fromEmail: string;
  maxSendsPerCampaign: number;
  sentCount: number;
  providerStopped: boolean;
  atCap: boolean;
  eligible: boolean;
};

function smtpUsageLabel(server: CampaignSmtpUsage) {
  if (server.providerStopped) return 'Provider limit';
  if (server.atCap) return 'At cap';
  if (!server.eligible) return 'Inactive';
  return 'Available';
}

function smtpSentLabel(server: CampaignSmtpUsage) {
  if (server.providerStopped) return 'Stopped';
  const sent = server.sentCount.toLocaleString();
  if (server.maxSendsPerCampaign > 0) return `${sent} / ${server.maxSendsPerCampaign.toLocaleString()}`;
  return `${sent} sent`;
}

function SmtpLimitPanel({
  campaignId,
  detail,
  busy,
  onContinue,
  onAbort,
}: {
  campaignId: string;
  detail: string;
  busy: boolean;
  onContinue: (smtpServerId: string) => void;
  onAbort: () => void;
}) {
  const { data: servers = [], isLoading } = useQuery(
    ['campaign-smtp-usage', campaignId],
    () => api.get<CampaignSmtpUsage[]>(`/campaigns/${campaignId}/smtp-usage`).then((r) => r.data),
    { refetchInterval: 4000 }
  );
  const eligibleIds = servers.filter((server) => server.eligible).map((server) => server.id).join('|');
  const [smtpServerId, setSmtpServerId] = useState('');
  useEffect(() => {
    const ids = eligibleIds ? eligibleIds.split('|') : [];
    setSmtpServerId((current) => (ids.includes(current) ? current : ids[0] ?? ''));
  }, [eligibleIds]);

  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
      <p className="text-sm text-amber-100">{detail}</p>
      <p className="text-xs text-neutral-300">
        Emails accepted on each SMTP server in this campaign. Continue on a server that still has room, or abort.
      </p>
      {isLoading ? (
        <p className="text-xs text-neutral-400">Loading SMTP activity…</p>
      ) : (
        <ul className="space-y-2">
          {servers.map((server) => {
            const selected = server.id === smtpServerId;
            return (
              <li key={server.id}>
                <label
                  className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${
                    server.eligible
                      ? selected
                        ? 'border-primary-400/60 bg-primary-500/10 cursor-pointer'
                        : 'border-white/10 bg-black/20 cursor-pointer'
                      : 'border-white/5 bg-black/10 opacity-70 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="radio"
                    name={`smtp-continue-${campaignId}`}
                    className="accent-primary-400"
                    checked={selected}
                    disabled={!server.eligible || busy}
                    onChange={() => setSmtpServerId(server.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-neutral-100 truncate">{server.name}</span>
                    <span className="block text-xs text-neutral-500 truncate">{server.fromEmail}</span>
                  </span>
                  <span className="text-sm tabular-nums text-neutral-100 whitespace-nowrap">{smtpSentLabel(server)}</span>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full whitespace-nowrap ${
                      server.eligible
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-red-500/15 text-red-300'
                    }`}
                  >
                    {smtpUsageLabel(server)}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {eligibleIds ? (
          <button
            type="button"
            disabled={busy || !smtpServerId}
            onClick={() => onContinue(smtpServerId)}
            className="tactical-btn-primary rounded text-sm disabled:opacity-50"
          >
            Continue
          </button>
        ) : (
          !isLoading && <p className="text-xs text-amber-200">No active SMTP server still has room for this campaign.</p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={onAbort}
          className="px-4 py-2 rounded text-sm bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
        >
          Abort
        </button>
      </div>
    </div>
  );
}

function formatCampaignDate(iso?: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

const statusColors: Record<string, string> = {
  DRAFT: 'bg-neutral-500',
  QUEUED: 'bg-amber-500',
  SENDING: 'bg-cyan-500',
  COMPLETED: 'bg-primary-500',
  FAILED: 'bg-red-500',
  PAUSED: 'bg-amber-600',
  SCHEDULED: 'bg-amber-500',
};

const CLI_COLORS: Record<CliLine['type'], string> = {
  cmd: 'text-white font-semibold',
  info: 'text-green-400/80',
  ok: 'text-green-300',
  warn: 'text-amber-400',
  error: 'text-red-400',
  blank: 'opacity-0 select-none',
};

let _cliId = 0;
function mkLine(text: string, type: CliLine['type'] = 'info'): CliLine {
  return { id: _cliId++, text, type };
}
function cliTs() {
  return new Date().toLocaleTimeString('en-US', { hour12: false });
}

export default function CampaignsPage() {
  const queryClient = useQueryClient();
  const { realtimeConnected = false } = useOutletContext<DashboardOutletContext>() ?? {
    realtimeConnected: false,
  };

  // Create campaign state
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [listId, setListId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [textBody, setTextBody] = useState('');
  const [htmlBody, setHtmlBody] = useState('');
  const [textTouched, setTextTouched] = useState(false);
  const [htmlTouched, setHtmlTouched] = useState(false);
  const [bodyFormat, setBodyFormat] = useState<'text' | 'html'>('text');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [replyTo, setReplyTo] = useState('');
  const [scheduledFor, setScheduledFor] = useState('');
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [createError, setCreateError] = useState('');

  // Edit campaign state
  const [editingCampaign, setEditingCampaign] = useState<{ id: string; name: string; subject: string } | null>(null);
  const [editName, setEditName] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editError, setEditError] = useState('');

  // View campaign (history modal)
  const [viewCampaignId, setViewCampaignId] = useState<string | null>(null);

  // CLI progress dialog
  const [cliCampaignId, setCliCampaignId] = useState<string | null>(null);
  const [cliLines, setCliLines] = useState<CliLine[]>([]);
  const cliLastSentRef = useRef(-1);
  const cliLastFailedRef = useRef(-1);
  const cliLastBouncedRef = useRef(-1);
  const cliLastSkippedRef = useRef(-1);
  const cliLastStatusRef = useRef('');
  const cliScrollRef = useRef<HTMLDivElement>(null);

  // Misc
  const [startingId, setStartingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [campaignListPage, setCampaignListPage] = useState(0);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  // Auto-scroll CLI to bottom when lines are added
  useEffect(() => {
    if (cliScrollRef.current) {
      cliScrollRef.current.scrollTop = cliScrollRef.current.scrollHeight;
    }
  }, [cliLines]);

  // ─── Queries ───────────────────────────────────────────────────────────────

  const hasActiveCampaign = (c: { status: string }) => c.status === 'QUEUED' || c.status === 'SENDING';

  const pollCampaignListInterval = useCallback((data: unknown) => pollIntervalCampaignList(data), []);

  const pollCampaignDetailInterval = useCallback(
    (data: unknown) => pollIntervalCampaignDetail(data),
    []
  );

  const pollCampaignCliInterval = useCallback(
    (data: unknown) => {
      if (!cliCampaignId) return false;
      const d = data as CampaignDetail | undefined;
      if (startingId === cliCampaignId) return 500;
      if (!d) return 500;
      // Keep polling while modal is open so first status transitions show instantly.
      if (d.status === 'COMPLETED' || d.status === 'FAILED' || d.status === 'CANCELLED') {
        return realtimeConnected ? 1500 : false;
      }
      return 500;
    },
    [cliCampaignId, startingId, realtimeConnected]
  );

  const { data: campaigns = [], isLoading } = useQuery<CampaignListItem[]>(
    ['campaigns'],
    async () => {
      const { data } = await api.get<CampaignListItem[]>('/campaigns');
      return data;
    },
    {
      refetchInterval: pollCampaignListInterval,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
    }
  );

  const hasRunningCampaign = useMemo(
    () => Array.isArray(campaigns) && campaigns.some(hasActiveCampaign),
    [campaigns]
  );

  const { data: stats, isLoading: statsLoading, error: statsError } = useQuery(
    ['dashboard-stats'],
    () => api.get('/dashboard/stats').then((r) => r.data),
    {
      refetchInterval: () => (hasRunningCampaign ? 1500 : 8000),
      refetchIntervalInBackground: true,
      retry: 2,
      refetchOnWindowFocus: true,
    }
  );

  const {
    data: campaignDetail,
    isLoading: campaignDetailLoading,
    error: campaignDetailError,
  } = useQuery<CampaignDetail>({
    queryKey: ['campaign', viewCampaignId],
    queryFn: async () => {
      const { data } = await api.get(`/campaigns/${viewCampaignId}`);
      return data;
    },
    enabled: !!viewCampaignId,
    refetchInterval: pollCampaignDetailInterval,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });

  // Shares cache with the view modal when both reference the same campaign id
  const { data: cliData } = useQuery<CampaignDetail>({
    queryKey: ['campaign', cliCampaignId],
    queryFn: async () => {
      const { data } = await api.get(`/campaigns/${cliCampaignId}`);
      return data;
    },
    enabled: !!cliCampaignId,
    refetchInterval: pollCampaignCliInterval,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });

  // Process incoming CLI data and append log lines
  useEffect(() => {
    if (!cliData) return;
    const figures = campaignFigures(cliData);
    const { accepted, failed, bounced, skipped, pending, processed, pct } = figures;
    const { totalRecipients, status } = cliData;
    const pctLabel = pct.toFixed(1);

    if (cliLastSentRef.current >= 0 && accepted > cliLastSentRef.current) {
      const delta = accepted - cliLastSentRef.current;
      setCliLines((prev) => [
        ...prev,
        mkLine(
          `[${cliTs()}] SMTP  +${delta} accepted  │  ${processed}/${totalRecipients} processed (${pctLabel}%)  │  ${pending} remaining`,
          'ok'
        ),
      ]);
    }
    cliLastSentRef.current = accepted;

    if (cliLastFailedRef.current >= 0 && failed > cliLastFailedRef.current) {
      const fd = failed - cliLastFailedRef.current;
      setCliLines((prev) => [
        ...prev,
        mkLine(
          `[${cliTs()}] WARN  +${fd} failure(s)  │  ${failed} failed  │  ${processed}/${totalRecipients} processed`,
          'warn'
        ),
      ]);
    }
    cliLastFailedRef.current = failed;

    if (cliLastBouncedRef.current >= 0 && bounced > cliLastBouncedRef.current) {
      const bd = bounced - cliLastBouncedRef.current;
      setCliLines((prev) => [
        ...prev,
        mkLine(
          `[${cliTs()}] WARN  +${bd} bounce(s)  │  ${bounced} bounced  │  address suppressed`,
          'warn'
        ),
      ]);
    }
    cliLastBouncedRef.current = bounced;

    if (cliLastSkippedRef.current >= 0 && skipped > cliLastSkippedRef.current) {
      const sd = skipped - cliLastSkippedRef.current;
      setCliLines((prev) => [
        ...prev,
        mkLine(
          `[${cliTs()}] INFO  +${sd} skipped (already sent, failed, or suppressed)  │  ${skipped} skipped`,
          'info'
        ),
      ]);
    }
    cliLastSkippedRef.current = skipped;

    // Status transitions (refs may use :DONE suffix after terminal states)
    const prevStatusRaw = cliLastStatusRef.current;
    const prevStatus = prevStatusRaw.replace(/:DONE$/, '');
    if (prevStatusRaw.endsWith(':DONE') && status !== prevStatus) {
      cliLastStatusRef.current = prevStatus;
    }
    if (status !== prevStatus) {
      if (status === 'QUEUED' && prevStatus === 'DRAFT') {
        setCliLines((prev) => [
          ...prev,
          mkLine(`[${cliTs()}] INFO  Jobs queued — waiting for worker...`, 'info'),
        ]);
      } else if (status === 'SENDING' && prevStatus === 'QUEUED') {
        setCliLines((prev) => [
          ...prev,
          mkLine(`[${cliTs()}] INFO  Worker picked up jobs — sending in progress...`, 'info'),
        ]);
      } else if (status === 'SENDING' && prevStatus === 'DRAFT') {
        setCliLines((prev) => [
          ...prev,
          mkLine(`[${cliTs()}] INFO  Worker pipeline active — sending to recipients...`, 'info'),
        ]);
      }

      if (status === 'COMPLETED' && !prevStatusRaw.endsWith(':DONE')) {
        setCliLines((prev) => [
          ...prev,
          mkLine('', 'blank'),
          mkLine(`[${cliTs()}] ██████  CAMPAIGN COMPLETED  ██████`, 'ok'),
          mkLine(`[${cliTs()}] INFO  Accepted: ${accepted}  │  Failed: ${failed}  │  Bounced: ${bounced}  │  Skipped: ${skipped}  │  Total: ${totalRecipients}`, 'info'),
          mkLine(`[${cliTs()}] INFO  Processed: ${pctLabel}%`, 'info'),
          mkLine('', 'blank'),
          mkLine('sparkmailer@vps:~$ █', 'cmd'),
        ]);
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        cliLastStatusRef.current = 'COMPLETED:DONE';
        return;
      }

      if ((status === 'FAILED' || status === 'CANCELLED') && !prevStatusRaw.endsWith(':DONE')) {
        setCliLines((prev) => [
          ...prev,
          mkLine('', 'blank'),
          mkLine(`[${cliTs()}] ERROR Campaign ${status} — check SMTP configuration`, 'error'),
          mkLine('', 'blank'),
          mkLine('sparkmailer@vps:~$ █', 'cmd'),
        ]);
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        cliLastStatusRef.current = `${status}:DONE`;
        return;
      }

      if (status === 'PAUSED' && !prevStatusRaw.endsWith(':DONE')) {
        setCliLines((prev) => [
          ...prev,
          mkLine('', 'blank'),
          mkLine(
            cliData?.metadata?.pauseReason === 'smtp-limit'
              ? `[${cliTs()}] WARN  Campaign PAUSED — ${cliData.metadata.pauseDetail || 'SMTP send limit reached'}. Choose another server or abort.`
              : cliData?.metadata?.pauseReason === 'smtp'
              ? `[${cliTs()}] WARN  Campaign PAUSED — SMTP unavailable. It resumes from the remaining addresses when the server is reactivated (${processed}/${totalRecipients} processed)`
              : `[${cliTs()}] WARN  Campaign PAUSED — progress saved (${processed}/${totalRecipients} processed)`,
            'warn'
          ),
          mkLine('', 'blank'),
          mkLine('sparkmailer@vps:~$ █', 'cmd'),
        ]);
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        cliLastStatusRef.current = 'PAUSED:DONE';
        return;
      }

      cliLastStatusRef.current = status;
    }
  }, [cliData, queryClient]);

  // Open the CLI dialog for a campaign, generating boot lines
  const openCliFor = useCallback(
    (campaign: CampaignListItem) => {
      _cliId = 0;
      const figures = campaignFigures(campaign);
      cliLastSentRef.current = figures.accepted;
      cliLastFailedRef.current = figures.failed;
      cliLastBouncedRef.current = figures.bounced;
      cliLastSkippedRef.current = figures.skipped;
      cliLastStatusRef.current = campaign.status;
      const now = cliTs();
      const boot: CliLine[] = [
        mkLine(`sparkmailer@vps:~$ sparkmailer launch --campaign ${campaign.id.slice(0, 8)}`, 'cmd'),
        mkLine('', 'blank'),
        mkLine(`[${now}] INFO  ╔══════════════════════════════════════════╗`, 'info'),
        mkLine(`[${now}] INFO  ║      SparkMailer  ·  Campaign Engine     ║`, 'info'),
        mkLine(`[${now}] INFO  ╚══════════════════════════════════════════╝`, 'info'),
        mkLine('', 'blank'),
        mkLine(`[${now}] INFO  Campaign : "${campaign.name}"`, 'info'),
        mkLine(`[${now}] INFO  Subject  : ${campaign.subject}`, 'info'),
        mkLine(`[${now}] INFO  Target   : ${campaign.totalRecipients} recipients`, 'info'),
        mkLine(`[${now}] INFO  Accepted : ${figures.accepted}  │  Failed: ${figures.failed}  │  Bounced: ${figures.bounced}  │  Skipped: ${figures.skipped}  │  Pending: ${figures.pending}`, 'info'),
        mkLine('', 'blank'),
        mkLine(`[${now}] INFO  Watching recipient rows. Sending continues if this window is closed.`, 'info'),
        mkLine('', 'blank'),
      ];
      setCliLines(boot);
      setCliCampaignId(campaign.id);
    },
    []
  );

  // Pagination
  useEffect(() => {
    const maxPage = Math.max(0, Math.ceil(campaigns.length / CAMPAIGN_PAGE_SIZE) - 1);
    if (campaignListPage > maxPage) setCampaignListPage(maxPage);
  }, [campaigns.length, campaignListPage]);

  const paginatedCampaigns = useMemo(() => {
    const start = campaignListPage * CAMPAIGN_PAGE_SIZE;
    return campaigns.slice(start, start + CAMPAIGN_PAGE_SIZE);
  }, [campaigns, campaignListPage]);

  const listRangeStart = campaigns.length === 0 ? 0 : campaignListPage * CAMPAIGN_PAGE_SIZE + 1;
  const listRangeEnd = Math.min((campaignListPage + 1) * CAMPAIGN_PAGE_SIZE, campaigns.length);
  const showListPagination = campaigns.length > CAMPAIGN_PAGE_SIZE;

  const { data: lists = [] } = useQuery(['lists'], () => api.get('/lists').then((r) => r.data));
  const { data: templates = [] } = useQuery(['templates'], () => api.get('/templates').then((r) => r.data));
  const { data: smtpServersList = [], isLoading: smtpListLoading } = useQuery(
    ['smtp-servers'],
    () => api.get('/smtp-servers').then((r) => r.data),
    { retry: 2, refetchOnWindowFocus: true }
  );
  // ─── Mutations ─────────────────────────────────────────────────────────────

  const createCampaign = useMutation(
    (payload: {
      name: string;
      subject: string;
      listId: string;
      templateId?: string;
      customHtml?: string;
      bodyFormat?: 'text' | 'html';
      replyTo?: string;
      scheduledAt?: string;
      attachments?: { filename: string; contentType: string; content: string }[];
    }) => api.post('/campaigns', payload),
    {
      onSuccess: (res) => {
        const body = (res as { data?: { excludedCount?: number; scheduledAt?: string | null } }).data;
        const excluded = body?.excludedCount ?? 0;
        const excludedNote = excluded > 0
          ? ` ${excluded} ${excluded === 1 ? 'address was' : 'addresses were'} left off because they were already sent or failed.`
          : '';
        queryClient.invalidateQueries(['campaigns']);
        setCreateOpen(false);
        setName(''); setSubject(''); setListId(''); setTemplateId('');
        setTextBody(''); setHtmlBody(''); setTextTouched(false); setHtmlTouched(false); setBodyFormat('text'); setReplyTo(''); setScheduledFor(''); setAttachmentFiles([]); setCreateError('');
        setToast({
          type: 'success',
          message: body?.scheduledAt
            ? `Campaign scheduled for ${formatCampaignDate(body.scheduledAt)}.${excludedNote}`
            : `Campaign created. Press "Start Campaign" to send.${excludedNote}`,
        });
      },
      onError: (err: { response?: { data?: { error?: unknown } } }) => {
        const msg = String(err.response?.data?.error ?? 'Failed to create campaign');
        setCreateError(msg);
        setToast({ type: 'error', message: msg });
      },
    }
  );

  const startCampaign = useMutation(
    (id: string) => api.post(`/campaigns/${id}/start`),
    {
      onSuccess: (_, id) => {
        queryClient.setQueryData<CampaignDetail | undefined>(['campaign', id], (prev) =>
          prev ? { ...prev, status: 'QUEUED' } : prev
        );
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setStartingId(null);
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        const msg = err.response?.data?.error ?? 'Failed to start campaign';
        setToast({ type: 'error', message: msg });
        setStartingId(null);
        setCliCampaignId(null);
      },
    }
  );

  const pauseCampaign = useMutation(
    (id: string) => api.post(`/campaigns/${id}/pause`),
    {
      onSuccess: (_, id) => {
        queryClient.setQueryData<CampaignDetail | undefined>(['campaign', id], (prev) =>
          prev ? { ...prev, status: 'PAUSED' } : prev
        );
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setToast({ type: 'success', message: 'Campaign paused.' });
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        setToast({ type: 'error', message: err.response?.data?.error ?? 'Failed to pause' });
      },
    }
  );

  const resumeCampaign = useMutation(
    (id: string) => api.post(`/campaigns/${id}/resume`),
    {
      onSuccess: (_, id) => {
        queryClient.setQueryData<CampaignDetail | undefined>(['campaign', id], (prev) =>
          prev ? { ...prev, status: 'QUEUED' } : prev
        );
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries(['dashboard-stats']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setToast({ type: 'success', message: 'Campaign resumed.' });
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        setToast({ type: 'error', message: err.response?.data?.error ?? 'Failed to resume' });
        setCliCampaignId(null);
      },
    }
  );

  const continueWithSmtp = useMutation(
    ({ id, smtpServerId }: { id: string; smtpServerId: string }) =>
      api.post(`/campaigns/${id}/continue-smtp`, { smtpServerId }),
    {
      onSuccess: (_, { id }) => {
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setToast({ type: 'success', message: 'Campaign continued on the selected SMTP server.' });
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        setToast({ type: 'error', message: err.response?.data?.error ?? 'Could not continue the campaign' });
      },
    }
  );

  const abortLimitedCampaign = useMutation(
    (id: string) => api.post(`/campaigns/${id}/abort`),
    {
      onSuccess: (_, id) => {
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setToast({ type: 'success', message: 'Campaign aborted. Unsent addresses were not mailed.' });
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        setToast({ type: 'error', message: err.response?.data?.error ?? 'Could not abort the campaign' });
      },
    }
  );

  const updateCampaign = useMutation(
    ({ id, data }: { id: string; data: { name?: string; subject?: string } }) =>
      api.patch(`/campaigns/${id}`, data),
    {
      onSuccess: (_, { id }) => {
        queryClient.invalidateQueries(['campaigns']);
        queryClient.invalidateQueries({ queryKey: ['campaign', id] });
        setEditingCampaign(null);
        setEditError('');
        setToast({ type: 'success', message: 'Campaign updated.' });
      },
      onError: (err: { response?: { data?: { error?: unknown } } }) => {
        const msg = String(err.response?.data?.error ?? 'Failed to update');
        setEditError(msg);
        setToast({ type: 'error', message: msg });
      },
    }
  );

  const deleteCampaign = useMutation(
    (id: string) => api.delete(`/campaigns/${id}`),
    {
      onSuccess: (_, deletedId) => {
        queryClient.invalidateQueries(['campaigns']);
        queryClient.removeQueries({ queryKey: ['campaign', deletedId] });
        setViewCampaignId((openId) => (openId === deletedId ? null : openId));
        setToast({ type: 'success', message: 'Campaign deleted.' });
      },
      onError: (err: { response?: { data?: { error?: string } } }) => {
        setToast({ type: 'error', message: err.response?.data?.error ?? 'Failed to delete' });
      },
    }
  );

  // ─── Handlers ──────────────────────────────────────────────────────────────

  const MAX_ATTACHMENTS = 10;
  const MAX_FILE_SIZE_MB = 5;
  const MAX_FILE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

  const handleAttachmentChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const valid = files.filter((f) => f.size <= MAX_FILE_BYTES);
    const excess = files.filter((f) => f.size > MAX_FILE_BYTES);
    if (excess.length) setCreateError(`Some files exceed ${MAX_FILE_SIZE_MB}MB and were skipped.`);
    setAttachmentFiles((prev) => [...prev, ...valid].slice(0, MAX_ATTACHMENTS));
    e.target.value = '';
  };

  const removeAttachment = (index: number) => {
    setAttachmentFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const activeDraft = bodyFormat === 'html' ? htmlBody : textBody;

  const setActiveDraft = (value: string) => {
    if (bodyFormat === 'html') {
      setHtmlBody(value);
      setHtmlTouched(true);
    } else {
      setTextBody(value);
      setTextTouched(true);
    }
  };

  const switchBodyFormat = (next: 'text' | 'html') => {
    if (next === bodyFormat) return;
    if (next === 'html' && !htmlTouched && textBody.trim()) setHtmlBody(plainTextToEmailHtml(textBody));
    if (next === 'text' && !textTouched && htmlBody.trim()) setTextBody(htmlToPlainText(htmlBody));
    setBodyFormat(next);
  };

  const insertDraft = (chunk: string) => {
    const el = bodyRef.current;
    const current = bodyFormat === 'html' ? htmlBody : textBody;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + chunk + current.slice(end);
    setActiveDraft(next);
    requestAnimationFrame(() => {
      const node = bodyRef.current;
      if (!node) return;
      const caret = start + chunk.length;
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  };

  const handleBodyPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    const plain = plainTextFromClipboard(html, text);
    const office = isOfficeHtml(html);
    const rich = isRichHtml(html) && !office;
    const sourcePaste = text.trim().length > 0 && looksLikeHtml(text);
    const composerEmpty = !textBody.trim() && !htmlBody.trim();

    e.preventDefault();

    if (composerEmpty && rich) {
      setHtmlBody(sanitizeEmailHtml(html));
      setHtmlTouched(true);
      setTextBody(plain);
      setTextTouched(false);
      setBodyFormat('html');
      return;
    }

    if (bodyFormat === 'html') {
      if (sourcePaste) insertDraft(text);
      else if (rich && html) insertDraft(sanitizeEmailHtml(html));
      else insertDraft(plainTextToEmailHtml(plain));
      return;
    }
    insertDraft(plain);
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    if (!name.trim() || !subject.trim() || !listId) {
      setCreateError('Name, subject, and list are required');
      return;
    }
    const activeBody = (bodyFormat === 'html' ? htmlBody : textBody).trim();
    if (!activeBody && !templateId) {
      setCreateError('Write a message, or select an HTML template.');
      return;
    }
    let scheduledAt: string | undefined;
    if (scheduledFor) {
      const when = new Date(scheduledFor);
      if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        setCreateError('Choose a future date and time for the schedule.');
        return;
      }
      scheduledAt = when.toISOString();
    }
    if (attachmentFiles.length > MAX_ATTACHMENTS) {
      setCreateError(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`);
      return;
    }
    const doCreate = (attachmentsBase64?: { filename: string; contentType: string; content: string }[]) => {
      createCampaign.mutate({
        name: name.trim(), subject: subject.trim(), listId,
        templateId: templateId || undefined,
        customHtml: activeBody || undefined,
        bodyFormat: activeBody ? bodyFormat : undefined,
        replyTo: replyTo.trim() || undefined,
        scheduledAt,
        attachments: attachmentsBase64?.length ? attachmentsBase64 : undefined,
      });
    };
    if (attachmentFiles.length === 0) { doCreate(); return; }
    const reader = (file: File): Promise<string> =>
      new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => {
          const result = r.result as string;
          resolve(result.includes(',') ? result.split(',')[1] : result || '');
        };
        r.onerror = () => reject(new Error('Failed to read file'));
        r.readAsDataURL(file);
      });
    Promise.all(
      attachmentFiles.map(async (f) => ({
        filename: f.name,
        contentType: f.type || 'application/octet-stream',
        content: await reader(f),
      }))
    ).then(doCreate).catch(() => setCreateError('Failed to read attachment files.'));
  };

  const handleStartCampaign = useCallback(
    (c: CampaignListItem) => {
      setStartingId(c.id);
      openCliFor(c);
      void queryClient.invalidateQueries({ queryKey: ['campaign', c.id] });
      startCampaign.mutate(c.id);
    },
    [openCliFor, queryClient, startCampaign]
  );

  const handleResumeCampaign = useCallback(
    (c: CampaignListItem) => {
      openCliFor(c);
      void queryClient.invalidateQueries({ queryKey: ['campaign', c.id] });
      resumeCampaign.mutate(c.id);
    },
    [openCliFor, queryClient, resumeCampaign]
  );

  const handleWatchProgress = useCallback(
    (c: CampaignListItem) => {
      openCliFor(c);
    },
    [openCliFor]
  );

  // ─── Derived stats ─────────────────────────────────────────────────────────

  const smtpFromList = Array.isArray(smtpServersList) ? smtpServersList : [];
  const smtp = {
    total: smtpFromList.length,
    active: smtpFromList.filter((s: { isActive?: boolean }) => s.isActive).length,
    healthy: smtpFromList.filter((s: { isActive?: boolean; healthScore?: number }) => s.isActive && (s.healthScore ?? 0) >= 30).length,
    servers: smtpFromList as { name?: string; host: string; port: number; fromEmail: string }[],
  };
  const capacity = stats?.sendingCapacityPerHour ?? 0;
  const queuePending = stats?.queuePending ?? 0;
  const deliveryRate = stats?.deliveryRate ?? null;
  const campaignStats = stats?.campaigns ?? (() => {
    const counts = { total: campaigns.length, active: 0, scheduled: 0, completed: 0, draft: 0, paused: 0 };
    campaigns.forEach((c: { status: string; scheduledAt?: string | null }) => {
      if (c.status === 'QUEUED' || c.status === 'SENDING') counts.active += 1;
      else if (c.status === 'COMPLETED') counts.completed += 1;
      else if (isScheduledDraft(c)) counts.scheduled += 1;
      else if (c.status === 'DRAFT') counts.draft += 1;
      else if (c.status === 'PAUSED') counts.paused += 1;
    });
    return counts;
  })();

  const cliFigures = cliData ? campaignFigures(cliData) : null;
  const cliProgressPct = cliFigures?.pct ?? 0;
  const cliIsActive = cliData?.status === 'SENDING' || cliData?.status === 'QUEUED';

  // ─── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="p-8">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <h1 className="tactical-heading text-2xl">Campaigns</h1>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="tactical-btn-primary flex items-center gap-2 rounded"
          >
            <Icon name="add" size={20} />
            New campaign
          </button>
        </div>
        {campaigns.some((c) => c.status === 'PAUSED' && c.metadata?.pauseReason === 'smtp-limit') && (
          <div className="mb-6 space-y-3">
            {campaigns.filter((c) => c.status === 'PAUSED' && c.metadata?.pauseReason === 'smtp-limit').map((c) => (
              <SmtpLimitPanel
                key={c.id}
                campaignId={c.id}
                detail={c.metadata?.pauseDetail || `${c.name} reached an SMTP send limit.`}
                busy={continueWithSmtp.isLoading || abortLimitedCampaign.isLoading}
                onContinue={(smtpServerId) => continueWithSmtp.mutate({ id: c.id, smtpServerId })}
                onAbort={() => abortLimitedCampaign.mutate(c.id)}
              />
            ))}
          </div>
        )}

        {/* ── Create modal ── */}
        {createOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
            onClick={() => { setCreateOpen(false); setAttachmentFiles([]); setCreateError(''); }}
          >
            <div
              className="tactical-card border-t-2 border-t-primary-500/50 rounded-lg w-full max-w-2xl max-h-[90vh] overflow-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="p-6 border-b border-white/[0.08]">
                <h2 className="font-heading font-semibold text-xl text-neutral-100 tracking-tight">Create campaign</h2>
                <p className="tactical-label mt-1 normal-case text-neutral-500">Write the email in normal text. Choose a template only when you want an HTML design.</p>
              </div>
              <form onSubmit={handleCreate} className="p-6 space-y-4">
                <div className="rounded-lg border border-primary-500/40 bg-primary-500/10 p-4">
                  <label className="block text-sm font-semibold text-neutral-100 mb-1" htmlFor="campaign-schedule">Schedule send</label>
                  <p className="text-xs text-neutral-300 mb-3">Optional. Pick a date and time to send automatically, or leave it empty and start the campaign yourself.</p>
                  <input
                    id="campaign-schedule"
                    type="datetime-local"
                    value={scheduledFor}
                    onChange={(e) => setScheduledFor(e.target.value)}
                    className="tactical-input px-4 py-2 rounded text-neutral-100"
                  />
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">Campaign name *</label>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="tactical-input px-4 py-2 rounded" required />
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">Email subject *</label>
                  <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} className="tactical-input px-4 py-2 rounded" required />
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">Email list *</label>
                  <select value={listId} onChange={(e) => setListId(e.target.value)} className="tactical-input px-4 py-2 rounded" required>
                    <option value="">Select a list</option>
                    {lists.filter((l: { id: string; name: string; contactCount: number; isRecycle?: boolean }) => !l.isRecycle).map((l: { id: string; name: string; contactCount: number }) => (
                      <option key={l.id} value={l.id}>{l.name} ({l.contactCount} contacts)</option>
                    ))}
                  </select>
                  <p className="text-xs text-neutral-500 mt-2">Addresses already sent or failed are left off this campaign.</p>
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">Template (optional)</label>
                  <select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className="tactical-input px-4 py-2 rounded">
                    <option value="">No template</option>
                    {templates.map((t: { id: string; name: string }) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">Reply-To address (optional)</label>
                  <input type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="reply@example.com" className="tactical-input px-4 py-2 rounded" />
                </div>
                <div>
                  <label className="tactical-label mb-1.5 normal-case text-neutral-400">
                    Attachments (optional, max {MAX_ATTACHMENTS} files, {MAX_FILE_SIZE_MB}MB each)
                  </label>
                  <input type="file" multiple onChange={handleAttachmentChange} className="tactical-input file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:bg-surface-600 file:text-neutral-200 file:text-sm" />
                  {attachmentFiles.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {attachmentFiles.map((f, i) => (
                        <li key={i} className="flex items-center justify-between text-sm text-neutral-300 bg-surface-700 rounded px-3 py-2 border border-white/5">
                          <span className="truncate flex-1" title={f.name}>{f.name}</span>
                          <span className="text-neutral-500 text-xs ml-2 font-mono">{(f.size / 1024).toFixed(1)} KB</span>
                          <button type="button" onClick={() => removeAttachment(i)} className="ml-2 text-red-400 hover:text-red-300" aria-label="Remove attachment">
                            <Icon name="close" size={18} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label className="tactical-label normal-case text-neutral-400 mb-0">Email message</label>
                    <div className="flex rounded border border-white/10 overflow-hidden text-xs">
                      <button
                        type="button"
                        onClick={() => switchBodyFormat('text')}
                        className={`px-3 py-1.5 ${bodyFormat === 'text' ? 'bg-primary-600 text-white' : 'bg-surface-800 text-neutral-400'}`}
                      >
                        Plain text
                      </button>
                      <button
                        type="button"
                        onClick={() => switchBodyFormat('html')}
                        className={`px-3 py-1.5 ${bodyFormat === 'html' ? 'bg-primary-600 text-white' : 'bg-surface-800 text-neutral-400'}`}
                      >
                        HTML
                      </button>
                    </div>
                  </div>
                  <textarea
                    ref={bodyRef}
                    value={activeDraft}
                    onChange={(e) => setActiveDraft(e.target.value)}
                    onPaste={handleBodyPaste}
                    placeholder="Enter your message..."
                    rows={12}
                    className={`tactical-input px-4 py-3 rounded text-sm leading-7 min-h-[16rem] ${bodyFormat === 'html' ? 'font-mono' : 'font-sans whitespace-pre-wrap'}`}
                    style={bodyFormat === 'text' ? { whiteSpace: 'pre-wrap' } : undefined}
                  />
                  <p className="text-xs text-neutral-500 mt-2">
                    {bodyFormat === 'text'
                      ? 'Plain text keeps paragraphs, blank lines, and spaces. Pasted letters stay text.'
                      : 'HTML is sent with its layout. Pasted plain text is wrapped so its line breaks stay.'}
                    {' '}Switching modes keeps the other version.
                    {templateId && !activeDraft.trim() ? ' The selected template will be sent.' : ''}
                    {templateId && activeDraft.trim() ? ' This message is sent instead of the template.' : ''}
                  </p>
                  {activeDraft.trim() && (
                    <div className="mt-3">
                      <p className="text-xs text-neutral-500 mb-1.5">Recipient preview</p>
                      {bodyFormat === 'text' || !looksLikeHtml(htmlBody) ? (
                        <div className="max-h-64 overflow-auto rounded border border-white/10 bg-white text-neutral-900 p-4 text-base leading-relaxed whitespace-pre-wrap break-words">
                          {bodyFormat === 'text' ? textBody : htmlBody}
                        </div>
                      ) : (
                        <div
                          className="max-h-64 overflow-auto rounded border border-white/10 bg-white text-neutral-900 p-4 text-base leading-relaxed break-words [&_a]:text-blue-700 [&_img]:max-w-full"
                          dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(htmlBody) }}
                        />
                      )}
                    </div>
                  )}
                </div>
                {createError && <p className="text-red-400 text-sm">{createError}</p>}
                <div className="flex gap-2 pt-2">
                  <button type="button" onClick={() => { setCreateOpen(false); setAttachmentFiles([]); setCreateError(''); }} className="tactical-btn-ghost rounded">Cancel</button>
                  <button type="submit" disabled={createCampaign.isLoading} className="tactical-btn-primary rounded">
                    {createCampaign.isLoading ? 'Creating…' : scheduledFor ? 'Schedule campaign' : 'Create campaign'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ── Overview metrics ── */}
        <section className="mb-10">
          <h2 className="font-heading font-semibold text-lg text-neutral-100 mb-4 tracking-tight">Bulk Email Campaigns</h2>
          {Boolean(statsError) && !statsLoading && (
            <p className="text-amber-400 text-sm mb-3 font-medium">Unable to load sending stats. Check your connection or license.</p>
          )}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-6">
            <div className="tactical-card rounded-lg p-4 border-t-2 border-t-primary-500/40">
              <p className="tactical-label text-neutral-500 normal-case flex items-center gap-1">
                <Icon name="dns" size={18} className="text-primary-500/70" /> SMTP Servers
              </p>
              {smtpListLoading ? (
                <p className="text-neutral-500 text-sm mt-1">Loading…</p>
              ) : (
                <>
                  <p className="text-xl font-heading font-bold text-neutral-100 mt-1 tracking-tight">{smtp.active}/{smtp.total} Active</p>
                  <p className="text-xs text-primary-400 mt-0.5 font-medium">
                    {smtp.healthy >= smtp.total && smtp.total > 0 ? 'Healthy' : smtp.total === 0 ? 'None configured' : 'Check status'}
                  </p>
                  {smtp.total > 0 && smtp.servers.length > 0 && (
                    <p className="text-xs text-neutral-500 mt-1 font-mono">
                      Using {smtp.servers.slice(0, 2).map((s) => `${s.name || s.host}:${s.port}`).join(', ')}
                      {smtp.total > 2 && `, +${smtp.total - 2} more`}
                    </p>
                  )}
                </>
              )}
            </div>
            <div className="tactical-card rounded-lg p-4">
              <p className="tactical-label text-neutral-500 normal-case flex items-center gap-1">
                <Icon name="speed" size={18} className="text-primary-500/70" /> Sending Capacity
              </p>
              <p className="text-xl font-heading font-bold text-neutral-100 mt-1 tracking-tight">
                {capacity >= 1000 ? `${(capacity / 1000).toFixed(0)}k` : capacity}/hour
              </p>
              <p className="text-xs text-neutral-500 mt-0.5">{capacity > 0 ? 'From configured SMTP' : 'Add SMTP in Settings'}</p>
            </div>
            <div className="tactical-card rounded-lg p-4">
              <p className="tactical-label text-neutral-500 normal-case flex items-center gap-1">
                <Icon name="schedule" size={18} className="text-primary-500/70" /> Queue Status
              </p>
              <p className="text-xl font-heading font-bold text-neutral-100 mt-1 tracking-tight">{queuePending} Pending</p>
              <p className="text-xs text-neutral-500 mt-0.5">{queuePending === 0 ? 'Queue empty' : 'In progress'}</p>
            </div>
            <div className="tactical-card rounded-lg p-4">
              <p className="tactical-label text-neutral-500 normal-case flex items-center gap-1">
                <Icon name="trending_up" size={18} className="text-primary-500/70" /> Delivery Rate
              </p>
              <p className="text-xl font-heading font-bold text-neutral-100 mt-1 tracking-tight">
                {deliveryRate != null ? `${deliveryRate}%` : '0%'}
              </p>
              <p className="text-xs text-neutral-500 mt-0.5">{deliveryRate != null ? 'Accepted by the receiving server' : 'No delivery data'}</p>
            </div>
            <div className="tactical-card rounded-lg p-4 md:col-span-2">
              <p className="tactical-label text-neutral-500 normal-case flex items-center gap-1">
                <Icon name="campaign" size={18} className="text-primary-500/70" /> Total Campaigns
              </p>
              <p className="text-2xl font-heading font-bold text-neutral-100 mt-1 tracking-tight">{campaignStats.total}</p>
              <div className="flex flex-wrap gap-3 mt-2 text-xs font-medium">
                <span className="text-cyan-400">{campaignStats.active} Active</span>
                <span className="text-amber-400">{campaignStats.scheduled} Scheduled</span>
                <span className="text-primary-400">{campaignStats.completed} Completed</span>
                <span className="text-neutral-400">{campaignStats.draft} Drafts</span>
                <span className="text-amber-500">{campaignStats.paused} Paused</span>
              </div>
            </div>
          </div>

        </section>

        {/* ── Campaign list ── */}
        <section>
          <h2 className="font-heading font-semibold text-lg text-neutral-100 mb-4 tracking-tight">All Campaigns</h2>
          <div className="tactical-card rounded-lg overflow-hidden border-t-2 border-t-primary-500/40">
            <div className="p-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-heading font-semibold text-lg text-neutral-100 flex items-center gap-2 tracking-tight">
                  <Icon name="campaign" size={22} className="text-primary-500/80" /> Campaign list
                </h3>
                <p className="text-xs text-neutral-500 font-sans mt-0.5">
                  {campaigns.length === 0 ? (
                    <>No campaigns</>
                  ) : (
                    <>
                      Showing{' '}
                      <span className="text-neutral-300 font-medium">{listRangeStart}–{listRangeEnd}</span>{' '}
                      of <span className="text-neutral-300 font-medium">{campaigns.length}</span> campaigns
                    </>
                  )}
                </p>
              </div>
              <p className="text-xs text-neutral-500 font-sans flex items-center gap-1 md:hidden" aria-hidden="true">
                <Icon name="chevron_right" size={16} /> Scroll for more columns
              </p>
            </div>
            {isLoading ? (
              <div className="p-12 text-center text-neutral-500 font-medium">Loading...</div>
            ) : campaigns.length === 0 ? (
              <div className="p-12 text-center text-neutral-500 font-medium">
                No campaigns yet. Create your first campaign to get started.
              </div>
            ) : (
              <>
                <ScrollableListRegion ariaLabel="Campaign list">
                  <table className="w-full min-w-[1080px] table-fixed border-collapse">
                    <colgroup>
                      <col style={{ width: '17%' }} />
                      <col style={{ width: '21%' }} />
                      <col style={{ width: '11%' }} />
                      <col style={{ width: '19%' }} />
                      <col style={{ width: '11%' }} />
                      <col style={{ width: '21%' }} />
                    </colgroup>
                    <thead className="sticky top-0 z-10 bg-surface-900/95 backdrop-blur-sm border-b border-white/[0.08]">
                      <tr>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">Name</th>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">Subject</th>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">Status</th>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">Progress</th>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">List</th>
                        <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans normal-case whitespace-nowrap">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedCampaigns.map((c: CampaignListItem) => (
                          <tr key={c.id} className="border-b border-white/[0.06] hover:bg-white/[0.03] transition-colors">
                            <td className="py-4 px-4 align-top min-w-0">
                              <span className="font-medium text-neutral-100 truncate block min-w-0" title={c.name}>{c.name}</span>
                            </td>
                            <td className="py-4 px-4 align-top text-neutral-400 min-w-0">
                              <span className="truncate block min-w-0" title={c.subject}>{c.subject}</span>
                            </td>
                            <td className="py-4 px-4 align-top whitespace-nowrap">
                              <span className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded uppercase tracking-wider text-white ${statusColors[campaignStatusLabel(c)] || 'bg-neutral-600'}`}>
                                {campaignStatusLabel(c)}
                              </span>
                              {isScheduledDraft(c) && (
                                <p className="text-xs text-amber-300 mt-1">{formatCampaignDate(c.scheduledAt)}</p>
                              )}
                            </td>
                            <td className="py-4 px-4 align-top">
                              <div className="flex flex-col gap-1 min-w-0">
                                {(() => {
                                  const figures = campaignFigures(c);
                                  return (
                                    <>
                                      <div className="flex items-center gap-2 text-sm whitespace-nowrap flex-wrap">
                                        <span className="text-emerald-400">{figures.accepted} accepted</span>
                                        {figures.failed > 0 && <span className="text-red-400">{figures.failed} failed</span>}
                                        {figures.bounced > 0 && <span className="text-amber-300">{figures.bounced} bounced</span>}
                                        {figures.pending > 0 && <span className="text-amber-400">{figures.pending} pending</span>}
                                        <span className="text-neutral-500">/ {c.totalRecipients}</span>
                                        {figures.accepted > 0 && (
                                          <span className="text-neutral-400">{figures.opened} opens · {figures.clicked} clicks</span>
                                        )}
                                      </div>
                                      {c.totalRecipients > 0 && (
                                        <div className="w-32 h-1.5 bg-surface-600 rounded-full overflow-hidden">
                                          <div
                                            className={`h-full rounded-full ${
                                              c.status === 'SENDING' ? 'bg-cyan-400 transition-[width] duration-300 ease-out' : 'bg-emerald-500 transition-all duration-500'
                                            }`}
                                            style={{ width: `${Math.min(100, figures.pct)}%` }}
                                          />
                                        </div>
                                      )}
                                    </>
                                  );
                                })()}
                              </div>
                            </td>
                            <td className="py-4 px-4 align-top text-neutral-400 min-w-0">
                              <span className="truncate block min-w-0" title={c.list?.name || '—'}>{c.list?.name || '—'}</span>
                            </td>
                            <td className="py-4 px-4 align-top">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {/* Start Campaign */}
                                {c.status === 'DRAFT' && (
                                  <button
                                    type="button"
                                    onClick={() => handleStartCampaign(c)}
                                    disabled={startingId === c.id}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-primary-600 hover:bg-primary-500 text-white disabled:opacity-50 whitespace-nowrap transition-colors"
                                  >
                                    <Icon name="play_arrow" size={14} />
                                    {startingId === c.id ? 'Starting…' : isScheduledDraft(c) ? 'Start now' : 'Start Campaign'}
                                  </button>
                                )}
                                {/* Resume */}
                                {c.status === 'PAUSED' && c.metadata?.pauseReason !== 'smtp-limit' && (
                                  <button
                                    type="button"
                                    onClick={() => handleResumeCampaign(c)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-emerald-600 hover:bg-emerald-500 text-white whitespace-nowrap transition-colors"
                                  >
                                    <Icon name="play_arrow" size={14} />
                                    Resume
                                  </button>
                                )}
                                {/* Watch progress (for live campaigns) */}
                                {(c.status === 'QUEUED' || c.status === 'SENDING') && (
                                  <button
                                    type="button"
                                    onClick={() => handleWatchProgress(c)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-cyan-700 hover:bg-cyan-600 text-white whitespace-nowrap transition-colors"
                                  >
                                    <Icon name="terminal" size={14} />
                                    Progress
                                  </button>
                                )}
                                {/* View Campaign (history) */}
                                <button
                                  type="button"
                                  onClick={() => setViewCampaignId(c.id)}
                                  className="tactical-btn-ghost inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded whitespace-nowrap"
                                >
                                  <Icon name="history" size={14} />
                                  View Campaign
                                </button>
                              </div>
                            </td>
                          </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableListRegion>
                {showListPagination ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-white/[0.08] bg-surface-900/40">
                    <p className="text-xs text-neutral-500 font-sans">
                      Page <span className="text-neutral-300 font-medium tabular-nums">{campaignListPage + 1} / {Math.max(1, Math.ceil(campaigns.length / CAMPAIGN_PAGE_SIZE))}</span>
                    </p>
                    <div className="flex items-center gap-2">
                      <button type="button" disabled={campaignListPage <= 0} onClick={() => setCampaignListPage((p) => Math.max(0, p - 1))} className="tactical-btn-ghost rounded text-sm disabled:opacity-40 disabled:pointer-events-none">Previous</button>
                      <button type="button" disabled={(campaignListPage + 1) * CAMPAIGN_PAGE_SIZE >= campaigns.length} onClick={() => setCampaignListPage((p) => p + 1)} className="tactical-btn-primary rounded text-sm disabled:opacity-40 disabled:pointer-events-none">Next</button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </section>
      </div>

      {/* ── CLI Progress Dialog ── */}
      {cliCampaignId && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4">
          <div
            className="w-full max-w-4xl flex flex-col rounded-lg overflow-hidden"
            style={{
              height: '82vh',
              boxShadow: '0 0 0 1px rgba(34,197,94,0.25), 0 0 60px rgba(34,197,94,0.08)',
            }}
          >
            {/* Terminal title bar */}
            <div className="flex items-center justify-between px-4 py-2.5 bg-gray-900 border-b border-green-500/20 shrink-0">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-red-500/70" />
                <span className="w-3 h-3 rounded-full bg-yellow-500/70" />
                <span className="w-3 h-3 rounded-full bg-green-500/70" />
                <span className="ml-3 text-green-400/80 text-xs font-mono tracking-widest">
                  sparkmailer@vps — campaign-engine
                  {cliData && (
                    <span className="ml-2 text-green-500/50">[{cliData.name}]</span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {cliData && (cliData.status === 'SENDING' || cliData.status === 'QUEUED') && (
                  <button
                    type="button"
                    onClick={() => pauseCampaign.mutate(cliCampaignId)}
                    disabled={pauseCampaign.isLoading}
                    className="text-amber-400 hover:text-amber-300 text-xs font-mono px-2 py-1 border border-amber-500/30 rounded transition-colors disabled:opacity-50"
                  >
                    [PAUSE]
                  </button>
                )}
                {cliData?.status === 'PAUSED' && cliData.metadata?.pauseReason !== 'smtp-limit' && (
                  <button
                    type="button"
                    onClick={() =>
                      resumeCampaign.mutate(cliCampaignId)
                    }
                    disabled={resumeCampaign.isLoading}
                    className="text-emerald-400 hover:text-emerald-300 text-xs font-mono px-2 py-1 border border-emerald-500/30 rounded transition-colors disabled:opacity-50"
                  >
                    [RESUME]
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCliCampaignId(null)}
                  className="text-green-400/50 hover:text-green-400 text-sm font-mono px-2 py-0.5 rounded transition-colors"
                  title="Close (campaign continues in background)"
                >
                  [×]
                </button>
              </div>
            </div>

            {cliData?.status === 'PAUSED' && cliData.metadata?.pauseReason === 'smtp-limit' && (
              <div className="bg-gray-900 px-4 py-3 border-b border-amber-500/30">
                <SmtpLimitPanel
                  campaignId={cliCampaignId}
                  detail={cliData.metadata.pauseDetail || 'This SMTP server reached its send limit.'}
                  busy={continueWithSmtp.isLoading || abortLimitedCampaign.isLoading}
                  onContinue={(smtpServerId) => continueWithSmtp.mutate({ id: cliCampaignId, smtpServerId })}
                  onAbort={() => abortLimitedCampaign.mutate(cliCampaignId)}
                />
              </div>
            )}

            {/* Terminal output */}
            <div
              ref={cliScrollRef}
              className="flex-1 bg-gray-950 overflow-y-auto px-5 py-4 font-mono text-sm leading-6"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(0deg,transparent,transparent 23px,rgba(34,197,94,0.015) 23px,rgba(34,197,94,0.015) 24px)',
              }}
            >
              {cliLines.map((line) => (
                <div key={line.id} className={`whitespace-pre-wrap break-all ${CLI_COLORS[line.type]}`}>
                  {line.text || '\u00A0'}
                </div>
              ))}
              {cliIsActive && (
                <div className="text-green-400 mt-1 animate-pulse select-none">█</div>
              )}
            </div>

            {/* Progress footer */}
            {cliData && (
              <div className="shrink-0 bg-gray-900 border-t border-green-500/20 px-5 py-3">
                <div className="flex items-center justify-between text-xs font-mono mb-2">
                  <div className="flex items-center gap-3">
                    <span className={`font-semibold ${
                      cliData.status === 'SENDING' ? 'text-cyan-400' :
                      cliData.status === 'COMPLETED' ? 'text-green-400' :
                      cliData.status === 'PAUSED' ? 'text-amber-400' :
                      cliData.status === 'FAILED' ? 'text-red-400' :
                      'text-green-400/70'
                    }`}>
                      {cliData.status}
                    </span>
                    <span className="text-green-400/60">
                      {cliFigures?.processed.toLocaleString()} / {cliData.totalRecipients.toLocaleString()} processed
                    </span>
                    <span className="text-emerald-400/80">{cliFigures?.accepted} accepted</span>
                    {(cliFigures?.failed ?? 0) > 0 && (
                      <span className="text-red-400">{cliFigures?.failed} failed</span>
                    )}
                    {(cliFigures?.bounced ?? 0) > 0 && (
                      <span className="text-amber-300">{cliFigures?.bounced} bounced</span>
                    )}
                    {(cliFigures?.pending ?? 0) > 0 && (
                      <span className="text-green-400/50">{cliFigures?.pending} remaining</span>
                    )}
                    {(cliFigures?.accepted ?? 0) > 0 && (
                      <span className="text-sky-300/80">{cliFigures?.opened ?? 0} opens · {cliFigures?.clicked ?? 0} clicks</span>
                    )}
                  </div>
                  <span className="text-green-400/60 tabular-nums">
                    {cliProgressPct.toFixed(1)}%
                  </span>
                </div>
                <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      cliData.status === 'FAILED' ? 'bg-red-500' :
                      cliData.status === 'PAUSED' ? 'bg-amber-500' :
                      cliIsActive ? 'bg-green-500 transition-[width] duration-300 ease-out' : 'bg-green-500 transition-all duration-500'
                    }`}
                    style={{ width: `${cliProgressPct}%` }}
                  />
                </div>
                {cliIsActive && (
                  <p className="text-green-400/40 text-xs font-mono mt-1.5">
                    Close this window to continue monitoring in the background — campaign will keep running.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── View Campaign (history) modal ── */}
      {viewCampaignId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setViewCampaignId(null)}
        >
          <div
            className="tactical-card border-t-2 border-t-primary-500/50 rounded-lg w-full max-w-3xl max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 border-b border-white/[0.08] flex items-start justify-between gap-4">
              <div>
                <h2 className="font-heading font-semibold text-xl text-neutral-100 tracking-tight flex items-center gap-2">
                  <Icon name="history" size={24} className="text-primary-500/80" /> Campaign history
                </h2>
                <p className="text-xs text-neutral-500 mt-1 font-sans">Send history, delivery stats, and campaign details.</p>
              </div>
              <button
                type="button"
                onClick={() => setViewCampaignId(null)}
                className="tactical-btn-ghost rounded text-sm shrink-0"
              >
                Close
              </button>
            </div>
            <div className="p-6 space-y-6">
              {campaignDetailLoading && <p className="text-neutral-500 text-sm font-medium">Loading campaign…</p>}
              {campaignDetailError != null && !campaignDetailLoading && (
                <p className="text-amber-400 text-sm font-medium">Could not load campaign details.</p>
              )}
              {campaignDetail && !campaignDetailLoading && (
                <>
                  {/* Meta grid */}
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Name</p>
                      <p className="text-neutral-100 font-medium">{campaignDetail.name}</p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Status</p>
                      <span className={`inline-flex px-2 py-0.5 text-xs font-semibold rounded uppercase tracking-wider text-white ${statusColors[campaignStatusLabel(campaignDetail)] || 'bg-neutral-600'}`}>
                        {campaignStatusLabel(campaignDetail)}
                      </span>
                      {campaignDetail.metadata?.pauseReason === 'smtp-limit' && (
                        <div className="mt-3">
                          <SmtpLimitPanel
                            campaignId={campaignDetail.id}
                            detail={campaignDetail.metadata.pauseDetail || 'This SMTP server reached its send limit.'}
                            busy={continueWithSmtp.isLoading || abortLimitedCampaign.isLoading}
                            onContinue={(smtpServerId) => continueWithSmtp.mutate({ id: campaignDetail.id, smtpServerId })}
                            onAbort={() => abortLimitedCampaign.mutate(campaignDetail.id)}
                          />
                        </div>
                      )}
                      {campaignDetail.metadata?.pauseReason === 'smtp' && (
                        <p className="text-xs text-amber-300 mt-2">SMTP sending paused. Reactivating the server continues from the addresses that have not been sent or failed.</p>
                      )}
                    </div>
                    <div className="sm:col-span-2 rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Email subject</p>
                      <p className="text-neutral-100 font-medium">{campaignDetail.subject}</p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">List</p>
                      <p className="text-neutral-100 font-medium">
                        {campaignDetail.list?.name ?? '—'}
                        {campaignDetail.list?.contactCount != null && (
                          <span className="text-neutral-500 font-normal"> ({campaignDetail.list.contactCount} contacts)</span>
                        )}
                      </p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Template</p>
                      <p className="text-neutral-100 font-medium">
                        {campaignDetail.template?.name ?? (campaignDetail.metadata?.bodyFormat === 'html' ? '— (custom HTML)' : '— (normal text)')}
                      </p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Reply-To</p>
                      <p className="text-neutral-100 font-mono text-sm break-all">{campaignDetail.metadata?.replyTo?.trim() || '—'}</p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Scheduled send</p>
                      <p className="text-neutral-200 text-sm">{formatCampaignDate(campaignDetail.scheduledAt)}</p>
                    </div>
                    <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                      <p className="tactical-label text-neutral-500 normal-case mb-1">Started / completed</p>
                      <p className="text-neutral-400 text-sm">
                        {formatCampaignDate(campaignDetail.startedAt)} → {formatCampaignDate(campaignDetail.completedAt)}
                      </p>
                    </div>
                  </div>

                  {/* Attachments */}
                  <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                    <p className="tactical-label text-neutral-500 normal-case mb-2">Attachments</p>
                    {campaignDetail.metadata?.attachments && campaignDetail.metadata.attachments.length > 0 ? (
                      <ul className="space-y-2 text-sm">
                        {campaignDetail.metadata.attachments.map((a, i) => (
                          <li key={`${a.filename}-${i}`} className="flex flex-wrap gap-2 text-neutral-200 font-sans">
                            <span className="font-medium">{a.filename}</span>
                            <span className="text-neutral-500 font-mono text-xs">{a.contentType || 'application/octet-stream'}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-neutral-500 text-sm">None</p>
                    )}
                  </div>

                  {/* Email body preview */}
                  <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                    <p className="tactical-label text-neutral-500 normal-case mb-2">Email body</p>
                    {campaignDetail.metadata?.htmlContent?.trim() ? (
                      campaignDetail.metadata.bodyFormat !== 'text' && looksLikeHtml(campaignDetail.metadata.htmlContent) ? (
                      <>
                        <p className="text-xs text-neutral-500 mb-2 font-sans">HTML</p>
                        <div className="max-h-72 overflow-auto rounded border border-white/10 bg-white text-neutral-900 p-3 text-sm leading-relaxed break-words [&_a]:text-blue-700 [&_img]:max-w-full" dangerouslySetInnerHTML={{ __html: sanitizeEmailHtml(campaignDetail.metadata.htmlContent) }} />
                      </>
                      ) : (
                      <>
                        <p className="text-xs text-neutral-500 mb-2 font-sans">Plain text</p>
                        <div className="max-h-72 overflow-auto rounded border border-white/10 bg-white text-neutral-900 p-4 text-sm leading-relaxed whitespace-pre-wrap break-words">{campaignDetail.metadata.htmlContent}</div>
                      </>
                      )
                    ) : campaignDetail.template?.htmlContent?.trim() ? (
                      <>
                        <p className="text-xs text-neutral-500 mb-2 font-sans">From template "{campaignDetail.template.name}"</p>
                        <div className="max-h-72 overflow-auto rounded border border-white/10 bg-white text-neutral-900 p-3 text-sm leading-relaxed break-words [&_a]:text-blue-700 [&_img]:max-w-full" dangerouslySetInnerHTML={{ __html: campaignDetail.template.htmlContent }} />
                      </>
                    ) : (
                      <p className="text-neutral-500 text-sm">No HTML stored.</p>
                    )}
                  </div>

                  {/* Delivery stats */}
                  <div className="rounded-lg bg-surface-700/40 border border-white/[0.06] p-4">
                    <p className="tactical-label text-neutral-500 normal-case mb-3">Delivery history</p>

                    {/* Progress bar */}
                    {campaignDetail.totalRecipients > 0 && (
                      <div className="mb-4">
                        <div className="flex items-center justify-between text-xs font-mono text-neutral-400 mb-1.5">
                          <span>{campaignFigures(campaignDetail).processed.toLocaleString()} processed / {campaignDetail.totalRecipients.toLocaleString()} total</span>
                          <span>{campaignFigures(campaignDetail).pct.toFixed(1)}%</span>
                        </div>
                        <div className="h-2 bg-surface-600 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                            style={{ width: `${Math.min(100, campaignFigures(campaignDetail).pct)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-4 text-sm mb-3">
                      <span className="text-emerald-400 font-medium">{campaignFigures(campaignDetail).accepted} accepted</span>
                      {campaignFigures(campaignDetail).failed > 0 && (
                        <span className="text-red-400 font-medium">{campaignFigures(campaignDetail).failed} failed</span>
                      )}
                      {campaignFigures(campaignDetail).bounced > 0 && (
                        <span className="text-amber-300 font-medium">{campaignFigures(campaignDetail).bounced} bounced</span>
                      )}
                      {campaignFigures(campaignDetail).skipped > 0 && (
                        <span className="text-neutral-300 font-medium">{campaignFigures(campaignDetail).skipped} skipped</span>
                      )}
                      {campaignFigures(campaignDetail).pending > 0 && (
                        <span className="text-amber-400 font-medium">{campaignFigures(campaignDetail).pending} pending</span>
                      )}
                      <span className="text-neutral-500">/ {campaignDetail.totalRecipients} recipients</span>
                    </div>

                    {campaignDetail.recipientStatusCounts && Object.keys(campaignDetail.recipientStatusCounts).length > 0 && (
                      <div className="flex flex-wrap gap-2 text-xs text-neutral-400 font-mono">
                        {Object.entries(campaignDetail.recipientStatusCounts).map(([k, v]) => (
                          <span key={k} className="rounded bg-surface-800 px-2 py-0.5">{k}: {v}</span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[0.08]">
                    {/* Watch live progress */}
                    {(campaignDetail.status === 'SENDING' || campaignDetail.status === 'QUEUED') && (
                      <button
                        type="button"
                        onClick={() => {
                          setViewCampaignId(null);
                          handleWatchProgress({
                            id: campaignDetail.id,
                            name: campaignDetail.name,
                            subject: campaignDetail.subject,
                            totalRecipients: campaignDetail.totalRecipients,
                            sentCount: campaignDetail.sentCount,
                            status: campaignDetail.status,
                            failedCount: campaignDetail.failedCount,
                          });
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded bg-cyan-700 hover:bg-cyan-600 text-white transition-colors"
                      >
                        <Icon name="terminal" size={18} /> Watch live progress
                      </button>
                    )}
                    {/* Edit name/subject for PAUSED campaigns */}
                    {campaignDetail.status === 'PAUSED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setViewCampaignId(null);
                          setEditingCampaign({ id: campaignDetail.id, name: campaignDetail.name, subject: campaignDetail.subject });
                          setEditName(campaignDetail.name);
                          setEditSubject(campaignDetail.subject);
                          setEditError('');
                        }}
                        className="tactical-btn-ghost px-4 py-2 text-sm rounded"
                      >
                        Edit name &amp; subject
                      </button>
                    )}
                    {/* Delete (not allowed for running campaigns) */}
                    {campaignDetail.status !== 'QUEUED' && campaignDetail.status !== 'SENDING' && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm('Delete this campaign? This cannot be undone. Lists and contacts are not deleted.')) {
                            deleteCampaign.mutate(campaignDetail.id);
                          }
                        }}
                        disabled={deleteCampaign.isLoading}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-500 text-white text-sm font-medium rounded-lg disabled:opacity-50 sm:ml-auto transition-colors"
                      >
                        <Icon name="delete" size={18} />
                        {deleteCampaign.isLoading ? 'Deleting…' : 'Delete Campaign'}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Edit campaign modal ── */}
      {editingCampaign && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4" onClick={() => setEditingCampaign(null)}>
          <div className="tactical-card border-t-2 border-t-primary-500/50 rounded-lg w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-heading font-semibold text-lg text-neutral-100 mb-4 tracking-tight">Edit campaign</h2>
            <div className="space-y-4">
              <div>
                <label className="tactical-label mb-1.5 normal-case text-neutral-400">Name</label>
                <input type="text" value={editName} onChange={(e) => setEditName(e.target.value)} className="tactical-input px-3 py-2 text-sm rounded" />
              </div>
              <div>
                <label className="tactical-label mb-1.5 normal-case text-neutral-400">Subject</label>
                <input type="text" value={editSubject} onChange={(e) => setEditSubject(e.target.value)} className="tactical-input px-3 py-2 text-sm rounded" />
              </div>
              {editError && <p className="text-red-400 text-sm">{editError}</p>}
              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setEditingCampaign(null)} className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-lg text-sm">Cancel</button>
                <button
                  type="button"
                  disabled={updateCampaign.isLoading || !editName.trim() || !editSubject.trim()}
                  onClick={() => updateCampaign.mutate({ id: editingCampaign.id, data: { name: editName.trim(), subject: editSubject.trim() } })}
                  className="tactical-btn-primary rounded text-sm disabled:opacity-50"
                >
                  {updateCampaign.isLoading ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Toast ── */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm">
          <div className={`px-4 py-3 rounded shadow-lg text-sm font-medium ${toast.type === 'success' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}

