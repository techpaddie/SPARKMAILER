import { useState, useMemo, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import * as XLSX from 'xlsx';
import { api } from '../services/api';
import Icon from '../components/Icon';
import { ScrollableListRegion } from '../components/ScrollableListRegion';

type List = { id: string; name: string; contactCount: number; isRecycle?: boolean };
type Contact = { id: string; email: string; firstName?: string | null; lastName?: string | null };
type SelectedList = List & { contacts: Contact[] };
type ImportSource = 'paste' | 'file';

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

type ImportApiResponse = {
  added: number;
  total: number;
  skippedInvalid?: number;
  skippedRecycled?: number;
  invalidSamples?: string[];
};

async function extractEmailsFromFile(file: File): Promise<string[]> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.csv')) {
    const text = await file.text();
    return text.split(/[\n,;\s]+/);
  }

  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  const sheet = firstSheetName ? workbook.Sheets[firstSheetName] : undefined;
  if (!sheet) return [];

  const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, { header: 1, raw: false });
  const emails: string[] = [];

  for (const row of rows) {
    const values = Array.isArray(row) ? row : Object.values(row ?? {});
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) emails.push(text);
    }
  }

  return emails;
}

function buildImportNotice(d: ImportApiResponse): string {
  const parts: string[] = [];
  if (d.added > 0) {
    parts.push(`Added ${pluralize(d.added, 'new contact')}`);
  } else {
    parts.push('No new contacts added');
  }
  if ((d.skippedInvalid ?? 0) > 0) {
    parts.push(`skipped ${pluralize(d.skippedInvalid ?? 0, 'invalid address')}`);
  }
  if ((d.skippedRecycled ?? 0) > 0) {
    parts.push(`left out ${pluralize(d.skippedRecycled ?? 0, 'address')} already sent or failed`);
  }
  parts.push(`list now has ${d.total.toLocaleString()} contacts`);
  let s = `${parts.slice(0, -1).join(', ')} — ${parts[parts.length - 1]}.`;
  if ((d.invalidSamples?.length ?? 0) > 0) {
    s += ` Examples of rejected input: ${d.invalidSamples!.slice(0, 3).join('; ')}`;
    if ((d.invalidSamples?.length ?? 0) > 3) s += '…';
  }
  return s;
}

function parseApiError(err: { response?: { data?: { error?: unknown } } }): string {
  const raw = err.response?.data?.error;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'formErrors' in raw) {
    const r = raw as { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
    return r.formErrors?.[0] ?? Object.values(r.fieldErrors ?? {}).flat()[0] ?? 'Request failed';
  }
  if (raw && typeof raw === 'object') {
    const first = (Object.values(raw as Record<string, unknown>).flat().flat().filter(Boolean)[0] as string);
    return first ?? 'Request failed';
  }
  return 'Request failed';
}

export default function LeadsPage() {
  const queryClient = useQueryClient();
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [newListName, setNewListName] = useState('');
  const [createListError, setCreateListError] = useState('');
  const [importFileError, setImportFileError] = useState('');
  const [importFileNotice, setImportFileNotice] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [renameModal, setRenameModal] = useState<List | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteListConfirm, setDeleteListConfirm] = useState<List | null>(null);
  const [deleteListError, setDeleteListError] = useState('');
  const [listNotice, setListNotice] = useState('');
  const [deleteContactConfirm, setDeleteContactConfirm] = useState<{ listId: string; contact: Contact; recycle?: boolean } | null>(null);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [purgeConfirm, setPurgeConfirm] = useState<{ listId: string; all: boolean; contactIds: string[] } | null>(null);
  const [purgeError, setPurgeError] = useState('');

  const { data: lists = [], isLoading: listsLoading, error: listsError } = useQuery(
    ['lists'],
    () => api.get('/lists').then((r) => r.data),
    { retry: 1 }
  );
  const { data: selectedList, isLoading: listLoading, error: listError } = useQuery<SelectedList>(
    ['list', selectedListId],
    () => api.get(`/lists/${selectedListId}`).then((r) => r.data),
    { enabled: !!selectedListId, retry: false }
  );

  const createList = useMutation(
    (name: string) => api.post('/lists', { name }).then((r) => r.data),
    {
      onSuccess: () => {
        queryClient.invalidateQueries(['lists']);
        setCreateListError('');
        setNewListName('');
      },
      onError: (err) => {
        setCreateListError(parseApiError(err as Parameters<typeof parseApiError>[0]));
      },
    }
  );
  const updateList = useMutation(
    ({ id, name }: { id: string; name: string }) => api.patch(`/lists/${id}`, { name }),
    {
      onSuccess: (_, { id }) => {
        queryClient.invalidateQueries(['lists']);
        queryClient.invalidateQueries(['list', id]);
        setRenameModal(null);
      },
      onError: (err) => {
        setRenameValue(renameModal?.name ?? '');
        setCreateListError(parseApiError(err as Parameters<typeof parseApiError>[0]));
      },
    }
  );
  const deleteList = useMutation(
    (id: string) => api.delete(`/lists/${id}`),
    {
      onSuccess: (_, deletedId) => {
        queryClient.invalidateQueries(['lists']);
        queryClient.invalidateQueries(['campaigns']);
        setDeleteListError('');
        setListNotice('List deleted.');
        if (selectedListId === deletedId) setSelectedListId(null);
        setDeleteListConfirm(null);
      },
      onError: (err) => {
        setDeleteListError(parseApiError(err as Parameters<typeof parseApiError>[0]));
      },
    }
  );
  const importEmails = useMutation(
    (payload: { listId: string; emails: string[]; source: ImportSource }) =>
      api.post<ImportApiResponse>(`/lists/${payload.listId}/import`, { emails: payload.emails }),
    {
      onSuccess: (response, { listId, source }) => {
        queryClient.invalidateQueries(['lists']);
        queryClient.invalidateQueries(['list', listId]);
        const d = response.data;
        const notice = buildImportNotice(d);

        if (source === 'paste') {
          setPasteText('');
          setImportError('');
          setImportNotice(notice);
        } else {
          setImportFileError('');
          setImportFileNotice(notice);
        }
      },
      onError: (err, variables) => {
        const msg = parseApiError(err as Parameters<typeof parseApiError>[0]);
        if (variables.source === 'paste') {
          setImportError(msg);
        } else {
          setImportFileError(msg);
        }
      },
    }
  );
  const purgeRecycle = useMutation(
    async ({ listId, all, contactIds }: { listId: string; all: boolean; contactIds: string[] }) => {
      if (all) {
        const { data } = await api.post<{ deleted: number }>(`/lists/${listId}/purge`, { all: true });
        return data.deleted;
      }
      let deleted = 0;
      for (let index = 0; index < contactIds.length; index += 5000) {
        const { data } = await api.post<{ deleted: number }>(`/lists/${listId}/purge`, {
          contactIds: contactIds.slice(index, index + 5000),
        });
        deleted += data.deleted;
      }
      return deleted;
    },
    {
      onSuccess: (deleted, { listId }) => {
        queryClient.invalidateQueries(['lists']);
        queryClient.invalidateQueries(['list', listId]);
        queryClient.invalidateQueries(['campaigns']);
        setSelectedContactIds([]);
        setPurgeConfirm(null);
        setPurgeError('');
        setListNotice(deleted === 1 ? 'Deleted 1 address.' : `Deleted ${deleted.toLocaleString()} addresses.`);
      },
      onError: (err) => {
        setPurgeError(parseApiError(err as Parameters<typeof parseApiError>[0]));
      },
    }
  );

  const deleteContact = useMutation(
    ({ listId, contactId }: { listId: string; contactId: string }) =>
      api.delete(`/lists/${listId}/contacts/${contactId}`),
    {
      onSuccess: (_, { listId }) => {
        queryClient.invalidateQueries(['lists']);
        queryClient.invalidateQueries(['list', listId]);
        setDeleteContactConfirm(null);
      },
      onError: (err) => {
        setImportError(parseApiError(err as Parameters<typeof parseApiError>[0]));
      },
    }
  );

  const handlePasteImport = () => {
    if (!selectedListId) {
      setImportError('Select a list first');
      return;
    }
    setImportError('');
    setImportNotice('');
    const tokens = pasteText.split(/[\n,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (tokens.length === 0) {
      setImportError('Paste at least one email address.');
      return;
    }
    importEmails.mutate({
      listId: selectedListId,
      emails: tokens,
      source: 'paste',
    });
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!selectedListId) {
      setImportFileError('Select a list first');
      e.target.value = '';
      return;
    }
    setImportFileError('');
    setImportFileNotice('');

    try {
      const extractedEmails = await extractEmailsFromFile(file);
      const tokens = extractedEmails.map((s) => s.trim()).filter(Boolean);
      if (tokens.length === 0) {
        setImportFileError('No cells found. Put email addresses in the first column or anywhere in the sheet.');
        e.target.value = '';
        return;
      }

      importEmails.mutate({
        listId: selectedListId,
        emails: tokens,
        source: 'file',
      });
    } catch {
      setImportFileError('Failed to read file. Use Excel (.xlsx, .xls) or CSV with email values.');
    }

    e.target.value = '';
  };

  const openRename = (l: List) => {
    setRenameModal(l);
    setRenameValue(l.name);
    setCreateListError('');
  };

  useEffect(() => {
    if (listError && selectedListId) {
      queryClient.invalidateQueries(['lists']);
      setSelectedListId(null);
    }
  }, [listError, selectedListId, queryClient]);

  useEffect(() => {
    setImportError('');
    setImportNotice('');
    setImportFileError('');
    setImportFileNotice('');
    setSelectedContactIds([]);
    setPurgeConfirm(null);
    setPurgeError('');
  }, [selectedListId]);

  useEffect(() => {
    if (!listNotice) return undefined;
    const t = window.setTimeout(() => setListNotice(''), 5000);
    return () => clearTimeout(t);
  }, [listNotice]);

  const filteredContacts = useMemo(() => {
    const contacts = selectedList?.contacts ?? [];
    if (!contactSearch.trim()) return contacts;
    const q = contactSearch.trim().toLowerCase();
    return contacts.filter((c: Contact) => c.email.toLowerCase().includes(q));
  }, [selectedList?.contacts, contactSearch]);

  const displayContacts = filteredContacts.slice(0, 100);
  const totalContacts = selectedList?.contacts?.length ?? 0;
  const selectedContactSet = useMemo(() => new Set(selectedContactIds), [selectedContactIds]);
  const allRecycleSelected = totalContacts > 0 && selectedList?.contacts?.every((contact) => selectedContactSet.has(contact.id)) === true;

  const toggleRecycleContact = (contactId: string) => {
    setSelectedContactIds((current) =>
      current.includes(contactId) ? current.filter((id) => id !== contactId) : [...current, contactId]
    );
  };

  const toggleAllRecycleContacts = () => {
    const ids = selectedList?.contacts?.map((contact) => contact.id) ?? [];
    setSelectedContactIds(allRecycleSelected ? [] : ids);
  };
  const importLoading = importEmails.isLoading;

  return (
    <div className="p-8">
      <div className="max-w-7xl mx-auto">
        <h1 className="tactical-heading text-2xl">Leads</h1>
        <p className="tactical-label mb-4 normal-case text-neutral-500">
          Manage your email lists: create lists, paste or upload emails (.xlsx, .xls, .csv), and remove contacts.
        </p>
        {listNotice ? (
          <p className="mb-6 text-primary-400 text-sm font-medium rounded-lg bg-primary-500/10 border border-primary-500/20 px-4 py-3">
            {listNotice}
          </p>
        ) : null}
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1">
            <div className="bg-surface-800/50 border border-white/[0.08] rounded-xl p-6">
              <h2 className="text-lg font-semibold text-neutral-200 mb-4 flex items-center gap-2">
                <Icon name="folder" size={22} /> Your lists
              </h2>
              {listsLoading && <p className="text-neutral-500">Loading...</p>}
              {listsError != null && !listsLoading ? (
                <p className="text-amber-400 text-sm mb-4">Unable to load lists. Check your connection or license.</p>
              ) : null}
              {!listsLoading && !listsError && lists.length === 0 && (
                <p className="text-neutral-500 text-sm mb-4">No lists yet. Create one below.</p>
              )}
              {!listsLoading && lists.length > 0 && (
                <ScrollableListRegion ariaLabel="Your email lists" maxHeightClass="max-h-[min(55vh,420px)]" className="mb-4 pr-1 -mr-1">
                  <ul className="space-y-2">
                    {([...(lists as List[])].filter((l) => !l.isRecycle)).map((l) => (
                      <li key={l.id} className="flex items-center gap-1 group">
                        <button
                          type="button"
                          onClick={() => setSelectedListId(l.id)}
                          className={`flex-1 text-left px-4 py-2 rounded-lg text-sm transition-colors ${
                            selectedListId === l.id ? 'bg-primary-600/20 text-primary-400' : 'text-neutral-300 hover:bg-surface-800/50'
                          }`}
                        >
                          {l.name} <span className="text-neutral-500">({l.contactCount})</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); openRename(l); }}
                          className="p-1.5 text-neutral-500 hover:text-neutral-300 hover:bg-surface-800 rounded opacity-0 group-hover:opacity-100"
                          title="Rename list"
                        >
                          <Icon name="edit" size={18} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteListConfirm(l);
                            setDeleteListError('');
                            setCreateListError('');
                          }}
                          className="p-1.5 text-neutral-500 hover:text-red-400 hover:bg-surface-800 rounded opacity-0 group-hover:opacity-100"
                          title="Delete list"
                        >
                          <Icon name="delete" size={18} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </ScrollableListRegion>
              )}
              {(lists as List[]).some((l) => l.isRecycle) && (
                <div className="mb-4">
                  <p className="text-xs uppercase tracking-wider text-neutral-500 mb-2">Recycle List</p>
                  <ul className="space-y-2">
                    {(lists as List[]).filter((l) => l.isRecycle).map((l) => (
                      <li key={l.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedListId(l.id)}
                          className={`w-full text-left px-4 py-2 rounded-lg text-sm transition-colors ${
                            selectedListId === l.id ? 'bg-amber-500/15 text-amber-200' : 'text-neutral-300 hover:bg-surface-800/50'
                          }`}
                        >
                          {l.name} <span className="text-neutral-500">({l.contactCount})</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex gap-2 items-end">
                <div className="flex-1 space-y-1.5">
                  <label className="tactical-label normal-case text-neutral-400 sr-only">New list name</label>
                  <input
                    type="text"
                    placeholder="New list name"
                    value={newListName}
                    onChange={(e) => { setNewListName(e.target.value); setCreateListError(''); }}
                    className="tactical-input"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (newListName.trim()) createList.mutate(newListName.trim());
                  }}
                  disabled={createList.isLoading || !newListName.trim()}
                  className="tactical-btn-primary rounded text-sm disabled:opacity-50 shrink-0"
                >
                  {createList.isLoading ? 'Adding…' : 'Add'}
                </button>
              </div>
              {createListError && <p className="text-red-400 text-sm mt-2">{createListError}</p>}
            </div>
          </div>
          <div className="lg:col-span-2 space-y-6">
            {selectedListId ? (
              <>
                {selectedList?.isRecycle ? (
                  <div className="bg-surface-800/50 border border-amber-500/20 rounded-xl p-6">
                    <h2 className="text-lg font-semibold text-neutral-200 mb-2">Recycle List</h2>
                    <p className="text-neutral-400 text-sm">
                      Addresses move here after they are sent or permanently fail. Remove one address to mail it again, or select addresses and permanently delete them.
                    </p>
                  </div>
                ) : (
                <>
                <div className="bg-surface-800/50 border border-white/[0.08] rounded-xl p-6">
                  <h2 className="text-lg font-semibold text-neutral-200 mb-4 flex items-center gap-2">
                    <Icon name="mail" size={22} /> Paste email addresses
                  </h2>
                  <p className="text-neutral-500 text-sm mb-3">One per line, or comma/semicolon separated.</p>
                  <textarea
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={'email1@example.com\nemail2@example.com'}
                    rows={6}
                    className="w-full px-4 py-3 rounded-lg bg-surface-800 border border-white/10 text-neutral-100 placeholder-neutral-500 font-mono text-sm"
                  />
                  {importError && <p className="text-red-400 text-sm mt-2">{importError}</p>}
                  {importNotice && <p className="text-primary-400 text-sm mt-2 font-medium">{importNotice}</p>}
                  <button
                    type="button"
                    onClick={handlePasteImport}
                    disabled={importLoading || !pasteText.trim()}
                    className="mt-4 px-4 py-2 bg-primary-600 hover:bg-primary-500 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                  >
                    {importLoading ? 'Importing…' : 'Import to list'}
                  </button>
                </div>
                <div className="bg-surface-800/50 border border-white/[0.08] rounded-xl p-6">
                  <h2 className="font-heading text-lg font-semibold text-neutral-100 mb-1 flex items-center gap-2 tracking-tight">
                    <Icon name="upload_file" size={20} className="text-primary-500/80" /> Upload file
                  </h2>
                  <p className="text-neutral-500 text-sm mb-3 font-sans">.xlsx, .xls, or .csv. Emails are read from the first sheet or column.</p>
                  <label className="inline-flex items-center gap-2 px-4 py-2 bg-surface-700 hover:bg-surface-600 border border-white/10 rounded cursor-pointer text-sm font-sans text-neutral-200 transition-colors">
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handleFileSelect}
                      className="hidden"
                    />
                    <Icon name="upload_file" size={20} />
                    {importLoading ? 'Validating…' : 'Choose file'}
                  </label>
                  {importFileError && <p className="text-red-400 text-sm mt-2">{importFileError}</p>}
                  {importFileNotice && <p className="text-primary-400 text-sm mt-2 font-medium">{importFileNotice}</p>}
                </div>
                </>
                )}
                <div className="bg-surface-800/50 border border-white/[0.08] rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-white/[0.08] flex flex-wrap items-center gap-3">
                    <h2 className="font-heading text-lg font-semibold text-neutral-100 tracking-tight">Contacts ({totalContacts})</h2>
                    {totalContacts > 0 && (
                      <div className="flex-1 min-w-[12rem] max-w-xs">
                        <label className="sr-only">Search by email</label>
                        <input
                          type="text"
                          placeholder="Search by email…"
                          value={contactSearch}
                          onChange={(e) => setContactSearch(e.target.value)}
                          className="tactical-input w-full"
                        />
                      </div>
                    )}
                    {selectedList?.isRecycle && totalContacts > 0 && (
                      <div className="ml-auto flex items-center gap-3">
                        <label className="flex items-center gap-2 text-sm text-neutral-300">
                          <input
                            type="checkbox"
                            checked={allRecycleSelected}
                            onChange={toggleAllRecycleContacts}
                            className="accent-amber-400"
                          />
                          Select all
                        </label>
                        <button
                          type="button"
                          disabled={selectedContactIds.length === 0 || purgeRecycle.isLoading}
                          onClick={() => {
                            setPurgeError('');
                            setPurgeConfirm({
                              listId: selectedListId!,
                              all: allRecycleSelected,
                              contactIds: selectedContactIds,
                            });
                          }}
                          className="px-3 py-1.5 rounded text-sm bg-red-600 hover:bg-red-500 text-white disabled:opacity-40"
                        >
                          {allRecycleSelected ? 'Delete all' : 'Delete selected'}
                        </button>
                      </div>
                    )}
                  </div>
                  {listLoading && <div className="p-8 text-center text-neutral-500">Loading...</div>}
                  {!listLoading && totalContacts === 0 && (
                    <div className="p-8 text-center text-neutral-500">
                      {selectedList?.isRecycle ? 'No sent or failed addresses yet.' : 'No contacts yet. Paste or upload emails above.'}
                    </div>
                  )}
                  {!listLoading && totalContacts > 0 && filteredContacts.length === 0 && (
                    <div className="p-8 text-center text-neutral-500">No contacts match your search.</div>
                  )}
                  {!listLoading && displayContacts.length > 0 && (
                    <ScrollableListRegion ariaLabel="Contacts in selected list" className="pr-1 -mr-1">
                      <ul>
                        {displayContacts.map((c: Contact) => (
                          <li
                            key={c.id}
                            className="px-6 py-2 border-b border-white/[0.06] flex items-center justify-between gap-2 group text-neutral-300 text-sm"
                          >
                            <span className="flex items-center gap-3 min-w-0">
                              {selectedList?.isRecycle && (
                                <input
                                  type="checkbox"
                                  checked={selectedContactSet.has(c.id)}
                                  onChange={() => toggleRecycleContact(c.id)}
                                  aria-label={`Select ${c.email}`}
                                  className="accent-amber-400 shrink-0"
                                />
                              )}
                              <span className="truncate">{c.email}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setDeleteContactConfirm({ listId: selectedListId!, contact: c, recycle: Boolean(selectedList?.isRecycle) })}
                              className="p-1.5 text-neutral-500 hover:text-red-400 rounded opacity-0 group-hover:opacity-100"
                              title={selectedList?.isRecycle ? 'Remove from Recycle List' : 'Remove contact'}
                            >
                              <Icon name="delete" size={16} />
                            </button>
                          </li>
                        ))}
                        {filteredContacts.length > 100 && (
                          <li className="px-6 py-2 text-neutral-500 text-sm">
                            … and {filteredContacts.length - 100} more{selectedList?.isRecycle ? '. Select all includes every address on this list.' : ''}
                          </li>
                        )}
                      </ul>
                    </ScrollableListRegion>
                  )}
                </div>
              </>
            ) : (
              <div className="bg-surface-800/50 border border-white/[0.08] rounded-xl p-12 text-center text-neutral-500">
                Select a list to add or view contacts.
              </div>
            )}
          </div>
        </div>
      </div>

      {renameModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setRenameModal(null)}>
          <div className="tactical-card rounded-lg w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-heading text-lg font-semibold text-neutral-100 mb-4 tracking-tight">Rename list</h3>
            <div className="space-y-1.5 mb-4">
              <label className="tactical-label normal-case text-neutral-400">List name</label>
              <input
                type="text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                className="tactical-input"
                placeholder="List name"
              />
            </div>
            {createListError && <p className="text-red-400 text-sm mb-2 font-medium">{createListError}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => setRenameModal(null)} className="tactical-btn-ghost rounded text-sm">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => renameValue.trim() && updateList.mutate({ id: renameModal.id, name: renameValue.trim() })}
                disabled={updateList.isLoading || !renameValue.trim()}
                className="tactical-btn-primary rounded text-sm disabled:opacity-50"
              >
                {updateList.isLoading ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteListConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => {
            setDeleteListConfirm(null);
            setDeleteListError('');
          }}
        >
          <div className="tactical-card rounded-lg w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-heading text-lg font-semibold text-neutral-100 mb-2 tracking-tight">Delete list?</h3>
            <p className="text-neutral-400 text-sm mb-3 font-sans">
              “{deleteListConfirm.name}” and all its contacts will be removed. Any campaigns that used this list are
              removed as well, including their analytics for those sends. This cannot be undone.
            </p>
            {deleteListError ? <p className="text-red-400 text-sm mb-3 font-medium">{deleteListError}</p> : null}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteListConfirm(null);
                  setDeleteListError('');
                }}
                className="tactical-btn-ghost rounded text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => deleteList.mutate(deleteListConfirm.id)}
                disabled={deleteList.isLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded text-sm font-medium disabled:opacity-50 transition-colors"
              >
                {deleteList.isLoading ? 'Deleting…' : 'Delete list'}
              </button>
            </div>
          </div>
        </div>
      )}

      {purgeConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => { if (!purgeRecycle.isLoading) setPurgeConfirm(null); }}>
          <div className="tactical-card rounded-lg w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-heading text-lg font-semibold text-neutral-100 mb-2 tracking-tight">
              {purgeConfirm.all ? 'Permanently delete all addresses?' : `Permanently delete ${purgeConfirm.contactIds.length.toLocaleString()} addresses?`}
            </h3>
            <p className="text-neutral-400 text-sm mb-4">
              {purgeConfirm.all
                ? `All ${totalContacts.toLocaleString()} addresses on the Recycle List will be deleted, including their send records. This cannot be undone.`
                : 'The selected addresses will be deleted from the Recycle List, including their send records. This cannot be undone.'}
            </p>
            {purgeError ? <p className="text-red-400 text-sm mb-3 font-medium">{purgeError}</p> : null}
            <div className="flex gap-2">
              <button type="button" onClick={() => setPurgeConfirm(null)} disabled={purgeRecycle.isLoading} className="tactical-btn-ghost rounded text-sm disabled:opacity-50">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => purgeRecycle.mutate(purgeConfirm)}
                disabled={purgeRecycle.isLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded text-sm font-medium disabled:opacity-50 transition-colors"
              >
                {purgeRecycle.isLoading ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteContactConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => { setDeleteContactConfirm(null); setImportError(''); }}>
          <div className="tactical-card rounded-lg w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-heading text-lg font-semibold text-neutral-100 mb-2 tracking-tight">
              {deleteContactConfirm.recycle ? 'Remove from Recycle List?' : 'Remove contact?'}
            </h3>
            <p className={`text-neutral-400 text-sm font-sans break-all ${deleteContactConfirm.recycle ? 'mb-2' : 'mb-4'}`}>{deleteContactConfirm.contact.email}</p>
            {deleteContactConfirm.recycle && (
              <p className="text-neutral-500 text-sm mb-4">This address will no longer be listed here, and it can be added to a mailing list and sent again.</p>
            )}
            {importError && <p className="text-red-400 text-sm mb-2 font-medium">{importError}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => setDeleteContactConfirm(null)} className="tactical-btn-ghost rounded text-sm">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => deleteContact.mutate({ listId: deleteContactConfirm.listId, contactId: deleteContactConfirm.contact.id })}
                disabled={deleteContact.isLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded text-sm font-medium disabled:opacity-50 transition-colors"
              >
                {deleteContact.isLoading ? 'Removing…' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
