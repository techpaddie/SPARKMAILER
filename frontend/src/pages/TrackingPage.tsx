import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api';
import Icon from '../components/Icon';
import { ScrollableListRegion } from '../components/ScrollableListRegion';

type TrackingSummary = {
  sent: number;
  delivered: number;
  opened: number;
  openedTotal?: number;
  clicked: number;
  clickedTotal?: number;
  unsubscribes: number;
  bounces: number;
  failures: number;
  spamReports: number;
  suppressed: number;
};

type TrackingEvent = {
  id: string;
  email: string;
  domain?: string | null;
  createdAt: string;
  messageId?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  source?: string | null;
  stage?: string | null;
  action?: string | null;
  providerEvent?: string | null;
  reason?: string | null;
  description?: string | null;
  severity?: string | null;
  responseCode?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  eventType?: string;
};

type SuppressionItem = {
  id: string;
  email: string;
  reason?: string | null;
  domain?: string | null;
  createdAt: string;
};

type TrackingResponse = {
  summary: TrackingSummary;
  deliveryContext?: {
    labels: { bouncesShort: string; bouncesDetail: string };
  };
  recentEvents: TrackingEvent[];
  recentSent?: TrackingEvent[];
  recentDeliveries?: TrackingEvent[];
  recentOpens?: TrackingEvent[];
  recentClicks?: TrackingEvent[];
  recentBounces: TrackingEvent[];
  recentFailures: TrackingEvent[];
  recentUnsubscribes: TrackingEvent[];
  recentSpam: TrackingEvent[];
  recentSuppressions: SuppressionItem[];
};

type TabId = 'activity' | 'sent' | 'opens' | 'clicks' | 'bounces' | 'failures' | 'unsubscribes' | 'spam' | 'suppression';

const TABS: { id: TabId; label: string }[] = [
  { id: 'activity', label: 'Activity' },
  { id: 'sent', label: 'Sent' },
  { id: 'opens', label: 'Opens' },
  { id: 'clicks', label: 'Clicks' },
  { id: 'bounces', label: 'Bounces' },
  { id: 'failures', label: 'Failures' },
  { id: 'unsubscribes', label: 'Unsubscribes' },
  { id: 'spam', label: 'Spam reports' },
  { id: 'suppression', label: 'Suppression' },
];

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

function EmptyState({ label }: { label: string }) {
  return <div className="p-10 text-center text-neutral-500 font-medium">{label}</div>;
}

export default function TrackingPage() {
  const [activeTab, setActiveTab] = useState<TabId>('activity');
  const [selectedEvent, setSelectedEvent] = useState<TrackingEvent | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery<TrackingResponse>(
    ['dashboard-tracking'],
    async () => {
      const { data } = await api.get('/dashboard/tracking');
      return data;
    },
    { refetchInterval: 5_000, refetchIntervalInBackground: true, refetchOnWindowFocus: true }
  );

  const summary = data?.summary ?? {
    sent: 0,
    delivered: 0,
    opened: 0,
    openedTotal: 0,
    clicked: 0,
    clickedTotal: 0,
    unsubscribes: 0,
    bounces: 0,
    failures: 0,
    spamReports: 0,
    suppressed: 0,
  };

  const rows = useMemo(() => {
    if (!data) return [];
    if (activeTab === 'sent') return data.recentSent ?? data.recentDeliveries ?? [];
    if (activeTab === 'opens') return data.recentOpens ?? [];
    if (activeTab === 'clicks') return data.recentClicks ?? [];
    if (activeTab === 'bounces') return data.recentBounces ?? [];
    if (activeTab === 'failures') return data.recentFailures ?? [];
    if (activeTab === 'unsubscribes') return data.recentUnsubscribes ?? [];
    if (activeTab === 'spam') return data.recentSpam ?? [];
    if (activeTab === 'suppression') return data.recentSuppressions ?? [];
    return data.recentEvents ?? [];
  }, [activeTab, data]);

  async function copyValue(value: string, field: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((current) => (current === field ? null : current));
      }, 1800);
    } catch {
      // ignore clipboard failures
    }
  }

  function renderCopyButton(field: string, value?: string | null) {
    if (!value || value === '—') return null;
    return (
      <button
        type="button"
        onClick={() => copyValue(value, field)}
        className="inline-flex items-center gap-1 text-xs text-primary-400 hover:text-primary-300 transition-colors"
      >
        <Icon name={copiedField === field ? 'check' : 'content_copy'} size={15} />
        {copiedField === field ? 'Copied!' : 'Copy'}
      </button>
    );
  }

  const openRate = summary.sent > 0 ? Math.round((summary.opened / summary.sent) * 100) : null;
  const cards: { label: string; value: number; hint?: string; icon: string; tone?: string }[] = [
    { label: 'Sent', value: summary.sent, hint: 'Accepted by the receiving server', icon: 'mail' },
    { label: 'Opens', value: summary.opened, hint: summary.openedTotal && summary.openedTotal !== summary.opened ? `${summary.openedTotal} image loads` : 'Unique recipients', icon: 'visibility' },
    { label: 'Clicks', value: summary.clicked, hint: summary.clickedTotal && summary.clickedTotal !== summary.clicked ? `${summary.clickedTotal} clicks` : 'Unique recipients', icon: 'ads_click' },
    { label: 'Bounces', value: summary.bounces, icon: 'error', tone: 'text-amber-400' },
    { label: 'Failures', value: summary.failures, icon: 'cancel', tone: 'text-amber-400' },
    { label: 'Unsubscribes', value: summary.unsubscribes, icon: 'unsubscribe' },
    { label: 'Spam reports', value: summary.spamReports, icon: 'report', tone: 'text-red-400' },
    { label: 'Suppressed', value: summary.suppressed, icon: 'shield' },
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
          <div>
            <h1 className="tactical-heading text-2xl">Tracking</h1>
            <p className="text-neutral-500 mt-1 font-medium">
              Live activity from SMTP responses and from recipient opens, clicks, unsubscribes, and spam reports.
              {openRate != null ? ` Open rate ${openRate}%.` : ''}
            </p>
          </div>
        </div>

        {data?.deliveryContext && (
          <div className="mb-6 rounded-lg border border-white/[0.08] bg-surface-800/50 px-4 py-3 text-sm text-neutral-400 leading-relaxed">
            <p>{data.deliveryContext.labels.bouncesDetail}</p>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          {cards.map((card) => (
            <div key={card.label} className="tactical-card rounded-lg p-6 border-t-2 border-t-primary-500/40">
              <div className="flex items-center gap-2 tactical-label text-neutral-500 normal-case">
                <Icon name={card.icon} size={18} className="text-primary-500/70" /> {card.label}
              </div>
              <p className={`text-2xl font-heading font-bold mt-2 tracking-tight ${card.tone ?? 'text-neutral-100'}`}>{card.value}</p>
              {card.hint && <p className="text-xs text-neutral-500 mt-1">{card.hint}</p>}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 mb-6">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`${activeTab === tab.id ? 'tactical-btn-primary' : 'tactical-btn-ghost'} rounded text-sm`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="tactical-card rounded-lg overflow-hidden border-t-2 border-t-primary-500/40">
          <div className="p-4 border-b border-white/[0.08]">
            <h2 className="font-heading font-semibold text-lg text-neutral-100 tracking-tight">
              {TABS.find((tab) => tab.id === activeTab)?.label}
            </h2>
          </div>

          {isLoading ? (
            <EmptyState label="Loading tracking activity..." />
          ) : error ? (
            <div className="p-10 text-center text-amber-400 font-medium">Unable to load tracking data right now.</div>
          ) : rows.length === 0 ? (
            <EmptyState label="No activity in this view yet." />
          ) : activeTab === 'suppression' ? (
            <ScrollableListRegion ariaLabel="Suppression list">
              <table className="w-full min-w-[760px] table-fixed">
                <thead className="sticky top-0 z-10 bg-surface-900/95 backdrop-blur-sm border-b border-white/[0.08]">
                  <tr>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Email</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Reason</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Domain</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {(rows as SuppressionItem[]).map((item) => (
                    <tr key={item.id} className="border-b border-white/[0.06] hover:bg-white/[0.03] transition-colors">
                      <td className="py-4 px-4 text-neutral-100 font-sans">{item.email}</td>
                      <td className="py-4 px-4 text-neutral-400 font-sans capitalize">{item.reason ?? '—'}</td>
                      <td className="py-4 px-4 text-neutral-500 font-mono text-sm">{item.domain ?? '—'}</td>
                      <td className="py-4 px-4 text-neutral-400 font-sans whitespace-nowrap">{formatDate(item.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableListRegion>
          ) : (
            <ScrollableListRegion ariaLabel={`Tracking table: ${activeTab}`}>
              <table className="w-full min-w-[1080px] table-fixed">
                <thead className="sticky top-0 z-10 bg-surface-900/95 backdrop-blur-sm border-b border-white/[0.08]">
                  <tr>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Email</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Campaign</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Status</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Detail</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Created</th>
                    <th className="text-left py-4 px-4 text-xs font-medium tracking-wider text-neutral-500 font-sans whitespace-nowrap">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {(rows as TrackingEvent[]).map((item) => (
                    <tr key={item.id} className="border-b border-white/[0.06] hover:bg-white/[0.03] transition-colors">
                      <td className="py-4 px-4 text-neutral-100 font-sans truncate" title={item.email}>{item.email}</td>
                      <td className="py-4 px-4 text-neutral-400 font-sans">
                        <p className="text-neutral-100 truncate" title={item.campaignName ?? ''}>{item.campaignName ?? '—'}</p>
                      </td>
                      <td className="py-4 px-4 text-neutral-300 font-sans capitalize">{item.eventType?.toLowerCase() ?? '—'}</td>
                      <td className="py-4 px-4 text-neutral-400 font-sans truncate" title={item.reason ?? item.stage ?? ''}>
                        {item.reason ?? item.stage ?? '—'}
                      </td>
                      <td className="py-4 px-4 text-neutral-400 font-sans whitespace-nowrap">{formatDate(item.createdAt)}</td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedEvent(item)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-sm text-primary-400 hover:text-primary-300 hover:bg-white/[0.05] rounded transition-colors"
                        >
                          <Icon name="visibility" size={16} /> View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableListRegion>
          )}
        </div>
      </div>

      {selectedEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setSelectedEvent(null)}>
          <div className="tactical-card rounded-lg w-full max-w-2xl max-h-[90vh] overflow-auto p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h3 className="font-heading text-lg font-semibold text-neutral-100 tracking-tight">Event details</h3>
                <p className="text-neutral-500 text-sm mt-1 font-sans">Recorded by SparkMailer from the SMTP conversation or a recipient action.</p>
              </div>
              <button type="button" onClick={() => setSelectedEvent(null)} className="tactical-btn-ghost rounded text-sm">Close</button>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              {[
                ['Email', selectedEvent.email],
                ['Status', selectedEvent.eventType ?? '—'],
                ['Campaign', selectedEvent.campaignName ?? '—'],
                ['Stage', selectedEvent.stage ?? '—'],
                ['Severity', selectedEvent.severity ?? '—'],
                ['SMTP code', selectedEvent.responseCode != null ? String(selectedEvent.responseCode) : '—'],
                ['Message ID', selectedEvent.messageId ?? '—'],
                ['IP address', selectedEvent.ip ?? '—'],
                ['Detail', selectedEvent.reason ?? '—'],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-surface-700/60 border border-white/[0.08] p-4">
                  <div className="flex items-center justify-between gap-3 mb-1.5">
                    <p className="tactical-label normal-case text-neutral-500 mb-0">{label}</p>
                    {renderCopyButton(label, value)}
                  </div>
                  <p className="text-neutral-100 font-sans break-all">{value}</p>
                </div>
              ))}
              {selectedEvent.description && (
                <div className="rounded-lg bg-surface-700/60 border border-white/[0.08] p-4 sm:col-span-2">
                  <p className="tactical-label normal-case text-neutral-500 mb-1.5">Link</p>
                  <p className="text-neutral-100 font-sans break-all">{selectedEvent.description}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
