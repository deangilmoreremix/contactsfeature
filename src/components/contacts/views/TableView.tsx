import { useState } from 'react';
import { Contact } from '../../../types/contact';
import { viewPreferencesService } from '../../../services/viewPreferences.service';
import { GlassCard } from '../../ui/GlassCard';
import { ModernButton } from '../../ui/ModernButton';
import {
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Settings,
  Star,
  CheckSquare,
  Square,
  ChevronDown,
} from 'lucide-react';
import { useContactStore } from '../../../hooks/useContactStore';

interface TableViewProps {
  contacts: Contact[];
  onContactClick: (contact: Contact) => void;
  /** Optional controlled selection shared with the parent modal */
  selectedIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
}

interface ColumnDefinition {
  id: string;
  label: string;
  accessor: (contact: Contact) => any;
  sortable: boolean;
  width?: number;
  render?: (value: any, contact: Contact) => React.ReactNode;
}

const allColumns: ColumnDefinition[] = [
  {
    id: 'name',
    label: 'Name',
    accessor: (c) => c.name,
    sortable: true,
    width: 200,
    render: (value, contact) => (
      <div className="flex items-center gap-3">
        <img
          src={contact.avatarSrc}
          alt={contact.name}
          className="w-8 h-8 rounded-full object-cover"
          onError={(e) => {
            const target = e.currentTarget;
            target.onerror = null;
            target.src = 'https://images.pexels.com/photos/735911/pexels-photo-735911.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=2';
            target.style.opacity = '0.7';
          }}
          loading="lazy"
        />
        <div>
          <div className="flex items-center gap-2">
            <span className="font-medium text-gray-900 dark:text-white">{value}</span>
            {contact.isFavorite && <Star className="w-3 h-3 text-yellow-500 fill-yellow-500" />}
          </div>
        </div>
      </div>
    )
  },
  {
    id: 'email',
    label: 'Email',
    accessor: (c) => c.email,
    sortable: true,
    width: 220
  },
  {
    id: 'company',
    label: 'Company',
    accessor: (c) => c.company,
    sortable: true,
    width: 180
  },
  {
    id: 'title',
    label: 'Title',
    accessor: (c) => c.title,
    sortable: true,
    width: 180
  },
  {
    id: 'status',
    label: 'Status',
    accessor: (c) => c.status,
    sortable: true,
    width: 120,
    render: (value) => {
      const statusColors: Record<string, string> = {
        lead: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
        prospect: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
        customer: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
        churned: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
        active: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400',
        pending: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
        inactive: 'bg-gray-100 text-gray-700 dark:bg-gray-900/30 dark:text-gray-400'
      };
      return (
        <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${statusColors[value] || statusColors['inactive']}`}>
          {value}
        </span>
      );
    }
  },
  {
    id: 'interestLevel',
    label: 'Interest',
    accessor: (c) => c.interestLevel,
    sortable: true,
    width: 110,
    render: (value) => {
      const levelColors: Record<string, string> = {
        hot: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
        medium: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
        low: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
        cold: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'
      };
      return (
        <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${levelColors[value]}`}>
          {value}
        </span>
      );
    }
  },
  {
    id: 'aiScore',
    label: 'AI Score',
    accessor: (c) => c.aiScore || 0,
    sortable: true,
    width: 120,
    render: (value) => (
      <div className="flex items-center gap-2">
        <div className="flex-1 bg-gray-200 dark:bg-gray-700 rounded-full h-2">
          <div
            className="bg-gradient-to-r from-blue-500 to-blue-600 h-2 rounded-full"
            style={{ width: `${value}%` }}
          />
        </div>
        <span className="text-sm font-medium text-gray-700 dark:text-gray-300 w-8">
          {value}
        </span>
      </div>
    )
  },
  {
    id: 'lastConnected',
    label: 'Last Contact',
    accessor: (c) => c.lastConnected || 'Never',
    sortable: true,
    width: 150
  },
  {
    id: 'industry',
    label: 'Industry',
    accessor: (c) => c.industry || '-',
    sortable: true,
    width: 140
  },
  {
    id: 'phone',
    label: 'Phone',
    accessor: (c) => c.phone || '-',
    sortable: false,
    width: 150
  },
  {
    id: 'tags',
    label: 'Tags',
    accessor: (c) => c.tags || [],
    sortable: false,
    width: 200,
    render: (value: string[]) => (
      <div className="flex flex-wrap gap-1">
        {value.slice(0, 2).map((tag) => (
          <span
            key={tag}
            className="text-xs px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-full"
          >
            {tag}
          </span>
        ))}
        {value.length > 2 && (
          <span className="text-xs text-gray-500">+{value.length - 2}</span>
        )}
      </div>
    )
  }
];

type SortDirection = 'asc' | 'desc';

export function TableView({ contacts, onContactClick, selectedIds, onSelectionChange }: TableViewProps) {
  const [visibleColumns, setVisibleColumns] = useState<string[]>([
    'name', 'email', 'company', 'title', 'status', 'interestLevel', 'aiScore'
  ]);
  const [columnOrder, setColumnOrder] = useState<string[]>([
    'name', 'email', 'company', 'title', 'status', 'interestLevel', 'aiScore', 'lastConnected'
  ]);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [sortField, setSortField] = useState<string>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [localSelected, setLocalSelected] = useState<Set<string>>(new Set());
  const selectedContacts = selectedIds ? new Set(selectedIds) : localSelected;
  const setSelectedContacts = (next: Set<string>) => {
    if (onSelectionChange) onSelectionChange(Array.from(next));
    else setLocalSelected(next);
  };
  const [showColumnConfig, setShowColumnConfig] = useState(false);
  const updateContact = useContactStore((s) => s.updateContact);
  const deleteContacts = useContactStore((s) => s.deleteContacts);

  const bulkStatusOptions = ['lead', 'prospect', 'customer', 'churned', 'active', 'pending', 'inactive'];
  const bulkInterestOptions = ['hot', 'medium', 'low', 'cold'];

  const handleSort = (columnId: string) => {
    if (columnId === sortField) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(columnId);
      setSortDirection('asc');
    }
  };

  const sortedContacts = [...contacts].sort((a, b) => {
    const column = allColumns.find(col => col.id === sortField);
    if (!column) return 0;
    const aValue = column.accessor(a);
    const bValue = column.accessor(b);
    // Empty values always sort last
    const aEmpty = aValue === undefined || aValue === null || aValue === '';
    const bEmpty = bValue === undefined || bValue === null || bValue === '';
    if (aEmpty || bEmpty) return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
    let comparison: number;
    if (typeof aValue === 'number' && typeof bValue === 'number') {
      comparison = aValue - bValue;
    } else {
      comparison = String(aValue).localeCompare(String(bValue), undefined, { numeric: true, sensitivity: 'base' });
    }
    return sortDirection === 'asc' ? comparison : -comparison;
  });

  const loadTablePreferences = async () => {
    try {
      const prefs = (await viewPreferencesService.getTableColumnPreferences()) as {
        visible_columns: string[];
        column_order: string[];
        column_widths: Record<string, number>;
      } | null;
      if (prefs) {
        setVisibleColumns(prefs.visible_columns);
        setColumnOrder(prefs.column_order);
        setColumnWidths(prefs.column_widths);
      }
    } catch (error) {
      console.error('Failed to load table preferences', error);
    }
  };

  const saveTablePreferences = async () => {
    try {
      await viewPreferencesService.saveTableColumnPreferences(
        visibleColumns,
        columnOrder,
        columnWidths
      );
    } catch (error) {
      console.error('Failed to save table preferences', error);
    }
  };

  const toggleColumnVisibility = (columnId: string) => {
    setVisibleColumns(prev =>
      prev.includes(columnId)
        ? prev.filter(id => id !== columnId)
        : [...prev, columnId]
    );
    saveTablePreferences();
  };

  const toggleSelectAll = () => {
    setSelectedContacts(selectedContacts.size === contacts.length ? new Set() : new Set(contacts.map(c => c.id)));
  };

  const toggleSelectContact = (contactId: string) => {
    const next = new Set(selectedContacts);
    if (next.has(contactId)) next.delete(contactId);
    else next.add(contactId);
    setSelectedContacts(next);
  };

  const bulkUpdateField = async (field: string, value: any) => {
    const ids = Array.from(selectedContacts);
    if (ids.length === 0) return;
    // Update every selected contact through the store (persists via the API mapper)
    const results = await Promise.allSettled(ids.map(id => updateContact(id, { [field]: value } as Partial<Contact>)));
    const failed = results.filter(r => r.status === 'rejected').length;
    if (failed > 0) {
      alert(`${failed} of ${ids.length} contacts could not be updated.`);
    }
    setSelectedContacts(new Set());
    setShowColumnConfig(false);
  };

  const bulkDeleteContacts = async () => {
    const ids = Array.from(selectedContacts);
    if (!ids.length || !confirm(`Permanently delete ${ids.length} contact${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
    try {
      await deleteContacts(ids);
    } catch (error) {
      alert(error instanceof Error ? `Delete failed: ${error.message}` : 'Delete failed.');
      return;
    }
    setSelectedContacts(new Set());
    setShowColumnConfig(false);
  };

  const bulkExportSelected = () => {
    const selected = contacts.filter(c => selectedContacts.has(c.id));
    if (selected.length === 0) return;
    const fields: Array<[string, (c: Contact) => unknown]> = [
      ['Name', c => c.name], ['Email', c => c.email], ['Phone', c => c.phone],
      ['Title', c => c.title], ['Company', c => c.company], ['Status', c => c.status],
      ['Interest', c => c.interestLevel], ['AI Score', c => c.aiScore],
      ['Tags', c => (c.tags ?? []).join('; ')]
    ];
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = fields.map(([label]) => cell(label)).join(',');
    const rows = selected.map(c => fields.map(([, get]) => cell(get(c))).join(','));
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `contacts-export-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setSelectedContacts(new Set());
    setShowColumnConfig(false);
  };

  const bulkChangeStatus = async (status: string) => bulkUpdateField('status', status);
  const bulkChangeInterest = async (level: string) => bulkUpdateField('interestLevel', level);

  useState(() => { loadTablePreferences(); });

  const orderedColumns = columnOrder
    .map(id => allColumns.find(col => col.id === id))
    .filter((col): col is ColumnDefinition => col !== undefined && visibleColumns.includes(col.id));

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-4 px-2">
        <div className="flex items-center gap-3">
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Contact Table</h3>
          <span className="text-sm text-gray-500 dark:text-gray-400">({contacts.length} contacts)</span>
          {selectedContacts.size > 0 && (
            <span className="text-sm text-blue-600 dark:text-blue-400 font-medium">{selectedContacts.size} selected</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {selectedContacts.size > 0 && (
            <div className="relative">
              <GlassCard className="absolute right-0 top-full mt-2 w-64 z-50 shadow-xl border border-gray-200 dark:border-gray-700">
                <div className="p-2 border-b border-gray-200 dark:border-gray-700">
                  <p className="text-sm text-gray-600 dark:text-gray-400">{selectedContacts.size} selected</p>
                </div>
                <div className="p-2">
                  <button onClick={bulkExportSelected} className="w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md">Export Selected</button>
                  <div className="relative group">
                    <button className="w-full flex items-center justify-between px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md">
                      <span>Change Status</span><ChevronDown className="w-3 h-3" />
                    </button>
                    <div className="hidden group-hover:block absolute left-0 top-full mt-1 w-40 bg-white dark:bg-gray-800 shadow-lg border border-gray-200 dark:border-gray-700 rounded-md z-50">
                      {bulkStatusOptions.map(status => (
                        <button key={status} onClick={() => bulkChangeStatus(status)} className="w-full text-left px-3 py-1.5 text-sm capitalize hover:bg-gray-100 dark:hover:bg-gray-700">{status}</button>
                      ))}
                    </div>
                  </div>
                  <div className="relative group">
                    <button className="w-full flex items-center justify-between px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md">
                      <span>Change Interest</span><ChevronDown className="w-3 h-3" />
                    </button>
                    <div className="hidden group-hover:block absolute left-0 top-full mt-1 w-40 bg-white dark:bg-gray-800 shadow-lg border border-gray-200 dark:border-gray-700 rounded-md z-50">
                      {bulkInterestOptions.map(level => (
                        <button key={level} onClick={() => bulkChangeInterest(level)} className="w-full text-left px-3 py-1.5 text-sm capitalize hover:bg-gray-100 dark:hover:bg-gray-700">{level}</button>
                      ))}
                    </div>
                  </div>
                  <hr className="my-2 border-gray-200 dark:border-gray-700" />
                  <button onClick={bulkDeleteContacts} className="w-full text-left px-3 py-2 text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-md">Delete Selected</button>
                </div>
              </GlassCard>
              <ModernButton variant="primary" onClick={() => setShowColumnConfig(!showColumnConfig)} className="text-sm">Bulk Actions</ModernButton>
            </div>
          )}
          <ModernButton variant="outline" onClick={() => setShowColumnConfig(!showColumnConfig)} className="text-sm">Columns</ModernButton>
        </div>
      </div>

      {showColumnConfig && (
        <GlassCard className="mb-4 p-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {allColumns.map(column => (
              <label key={column.id} className="flex items-center gap-2 p-2 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={visibleColumns.includes(column.id)}
                  onChange={() => toggleColumnVisibility(column.id)}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-sm text-gray-700 dark:text-gray-300">{column.label}</span>
              </label>
            ))}
          </div>
        </GlassCard>
      )}

      <GlassCard className="flex-1 overflow-hidden">
        <div className="overflow-x-auto overflow-y-auto h-full">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-gray-800/50 sticky top-0 z-10">
              <tr>
                <th className="px-4 py-3 text-left w-12">
                  <button onClick={toggleSelectAll} className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">
                    {selectedContacts.size === contacts.length && contacts.length > 0 ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                  </button>
                </th>
                {orderedColumns.map(column => (
                  <th key={column.id} className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider" style={{ width: columnWidths[column.id] || column.width }}>
                    {column.sortable ? (
                      <button onClick={() => handleSort(column.id)} className="flex items-center gap-2 hover:text-gray-700 dark:hover:text-gray-300 transition-colors group">
                        <span>{column.label}</span>
                        {sortField === column.id ? (
                          sortDirection === 'asc' ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />
                        ) : (
                          <ArrowUpDown className="w-4 h-4 opacity-0 group-hover:opacity-50" />
                        )}
                      </button>
                    ) : <span>{column.label}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-800">
              {sortedContacts.map(contact => (
                <tr
                  key={contact.id}
                  className="hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer transition-colors"
                  onClick={() => onContactClick(contact)}
                >
                  <td className="px-4 py-3">
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleSelectContact(contact.id); }}
                      className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                    >
                      {selectedContacts.has(contact.id) ? <CheckSquare className="w-4 h-4 text-blue-600" /> : <Square className="w-4 h-4" />}
                    </button>
                  </td>
                  {orderedColumns.map(column => {
                    const value = column.render
                      ? column.render(column.accessor(contact), contact)
                      : column.accessor(contact);
                    return (
                      <td key={column.id} className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300 max-w-[200px]">
                        {value}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {sortedContacts.length === 0 && (
                <tr>
                  <td colSpan={orderedColumns.length + 1} className="px-4 py-12 text-center">
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <div className="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mb-4">
                        <Settings className="w-8 h-8 text-gray-400" />
                      </div>
                      <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">No contacts found</h3>
                      <p className="text-gray-500 dark:text-gray-400 max-w-sm">Try adjusting your filters or add new contacts to get started.</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </GlassCard>
    </div>
  );
}
