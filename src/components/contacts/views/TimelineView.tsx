import { useEffect, useMemo, useState } from 'react';
import { Contact } from '../../../types/contact';
import { GlassCard } from '../../ui/GlassCard';
import { ModernButton } from '../../ui/ModernButton';
import { supabase } from '../../../lib/supabase';
import type { JourneyEvent } from '../../../services/journeyService';
import {
  MessageSquare,
  UserPlus,
  TrendingUp,
  Calendar,
  Clock,
  Filter,
  Sparkles,
  FileText,
  Flag,
  Pencil
} from 'lucide-react';

interface TimelineViewProps {
  contacts: Contact[];
  onContactClick: (contact: Contact) => void;
}

type TimelineEventType =
  | 'created'
  | 'last_connected'
  | 'updated'
  | 'interaction'
  | 'milestone'
  | 'status_change'
  | 'ai_insight'
  | 'file_upload';

interface TimelineEvent {
  id: string;
  contactId: string;
  contact: Contact;
  type: TimelineEventType;
  title: string;
  description: string;
  timestamp: Date;
}

const eventTypeConfig: Record<TimelineEventType, { icon: typeof Clock; color: string; label: string }> = {
  created: { icon: UserPlus, color: 'bg-indigo-500', label: 'Created' },
  last_connected: { icon: Clock, color: 'bg-green-500', label: 'Last Connected' },
  updated: { icon: Pencil, color: 'bg-gray-500', label: 'Record Updated' },
  interaction: { icon: MessageSquare, color: 'bg-blue-500', label: 'Interaction' },
  milestone: { icon: Flag, color: 'bg-purple-500', label: 'Milestone' },
  status_change: { icon: TrendingUp, color: 'bg-orange-500', label: 'Status Change' },
  ai_insight: { icon: Sparkles, color: 'bg-pink-500', label: 'AI Insight' },
  file_upload: { icon: FileText, color: 'bg-yellow-500', label: 'File Upload' }
};

const validDate = (value: string | undefined): Date | null => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

export function TimelineView({ contacts, onContactClick }: TimelineViewProps) {
  const [selectedEventTypes, setSelectedEventTypes] = useState<Set<string>>(
    new Set(Object.keys(eventTypeConfig))
  );
  const [showFilters, setShowFilters] = useState(false);
  const [journeyEvents, setJourneyEvents] = useState<JourneyEvent[]>([]);
  const [journeyError, setJourneyError] = useState<string | null>(null);

  // Real journey events (table contact_journey_events) for the listed contacts,
  // fetched in one query. Demo contacts are in-memory only and have no rows.
  const journeyContactIds = useMemo(
    () => contacts.filter(c => !c.isMockData).map(c => c.id),
    [contacts]
  );

  useEffect(() => {
    if (journeyContactIds.length === 0) {
      setJourneyEvents([]);
      setJourneyError(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from('contact_journey_events')
        .select('*')
        .in('contact_id', journeyContactIds)
        .eq('is_predicted', false)
        .order('event_timestamp', { ascending: false })
        .limit(500);
      if (cancelled) return;
      if (error) {
        setJourneyError(`Could not load journey events: ${error.message}`);
        setJourneyEvents([]);
      } else {
        setJourneyError(null);
        setJourneyEvents((data ?? []) as unknown as JourneyEvent[]);
      }
    })();
    return () => { cancelled = true; };
  }, [journeyContactIds]);

  const events = useMemo((): TimelineEvent[] => {
    const result: TimelineEvent[] = [];
    const byId = new Map(contacts.map(c => [c.id, c]));

    contacts.forEach((contact) => {
      const created = validDate(contact.createdAt);
      if (created) {
        result.push({
          id: `${contact.id}-created`,
          contactId: contact.id,
          contact,
          type: 'created',
          title: 'Contact Added',
          description: `${contact.name} was added`,
          timestamp: created
        });
      }

      const connected = validDate(contact.lastConnected);
      if (connected) {
        result.push({
          id: `${contact.id}-last-connected`,
          contactId: contact.id,
          contact,
          type: 'last_connected',
          title: 'Last Connected',
          description: `Last contact recorded with ${contact.name}`,
          timestamp: connected
        });
      }

      const updated = validDate(contact.updatedAt);
      if (updated && (!created || updated.getTime() !== created.getTime())) {
        result.push({
          id: `${contact.id}-updated`,
          contactId: contact.id,
          contact,
          type: 'updated',
          title: 'Record Updated',
          description: `${contact.name}'s record was last modified`,
          timestamp: updated
        });
      }
    });

    journeyEvents.forEach((event) => {
      const contact = byId.get(event.contact_id);
      const timestamp = validDate(event.event_timestamp);
      if (!contact || !timestamp) return;
      result.push({
        id: `journey-${event.id}`,
        contactId: contact.id,
        contact,
        type: event.event_type,
        title: event.title,
        description: event.description ?? '',
        timestamp
      });
    });

    return result.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  }, [contacts, journeyEvents]);

  const filteredEvents = events.filter(event => selectedEventTypes.has(event.type));

  const toggleEventType = (type: string) => {
    const newSelected = new Set(selectedEventTypes);
    if (newSelected.has(type)) {
      newSelected.delete(type);
    } else {
      newSelected.add(type);
    }
    setSelectedEventTypes(newSelected);
  };

  const groupEventsByDate = () => {
    const grouped: Record<string, TimelineEvent[]> = {};

    filteredEvents.forEach(event => {
      const dateKey = event.timestamp.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });

      if (!grouped[dateKey]) {
        grouped[dateKey] = [];
      }
      grouped[dateKey].push(event);
    });

    return grouped;
  };

  const groupedEvents = groupEventsByDate();

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-4 px-2">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
            Activity Timeline
          </h3>
          <span className="text-sm text-gray-500 dark:text-gray-400">
            ({filteredEvents.length} events)
          </span>
        </div>

        <ModernButton
          variant="outline"
          onClick={() => setShowFilters(!showFilters)}
          className="text-sm flex items-center gap-2"
        >
          <Filter className="w-4 h-4" />
          Filter Events
        </ModernButton>
      </div>

      {journeyError && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700" role="alert">
          {journeyError}
        </div>
      )}

      {showFilters && (
        <GlassCard className="mb-4 p-4">
          <h4 className="font-semibold text-gray-900 dark:text-white mb-3">Event Types</h4>
          <div className="flex flex-wrap gap-2">
            {Object.entries(eventTypeConfig).map(([type, config]) => {
              const Icon = config.icon;
              const isSelected = selectedEventTypes.has(type);

              return (
                <button
                  key={type}
                  onClick={() => toggleEventType(type)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border-2 transition-all ${
                    isSelected
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                      : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:border-gray-300 dark:hover:border-gray-600'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="text-sm font-medium">{config.label}</span>
                </button>
              );
            })}
          </div>
        </GlassCard>
      )}

      <div className="flex-1 overflow-y-auto">
        {Object.entries(groupedEvents).map(([date, dateEvents]) => (
          <div key={date} className="mb-8">
            <div className="sticky top-0 bg-gradient-to-r from-blue-500 to-purple-600 text-white px-4 py-2 rounded-lg mb-4 shadow-lg z-10 flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span className="font-semibold">{date}</span>
            </div>

            <div className="relative pl-8 space-y-4">
              <div className="absolute left-4 top-0 bottom-0 w-0.5 bg-gradient-to-b from-blue-500 to-purple-600"></div>

              {dateEvents.map((event) => {
                const config = eventTypeConfig[event.type];
                const Icon = config.icon;

                return (
                  <div key={event.id} className="relative">
                    <div className={`absolute left-[-28px] w-8 h-8 rounded-full ${config.color} flex items-center justify-center shadow-lg z-10`}>
                      <Icon className="w-4 h-4 text-white" />
                    </div>

                    <GlassCard
                      className="ml-6 p-4 hover:shadow-lg transition-all duration-200 cursor-pointer"
                      onClick={() => onContactClick(event.contact)}
                    >
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex items-center gap-3 flex-1">
                           {event.contact.avatarSrc ? (
                             <img
                               src={event.contact.avatarSrc}
                               alt={event.contact.name}
                               className="w-10 h-10 rounded-full object-cover"
                               loading="lazy"
                             />
                           ) : (
                             <div className="w-10 h-10 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-sm font-semibold text-gray-600 dark:text-gray-300">
                               {event.contact.name.charAt(0).toUpperCase()}
                             </div>
                           )}
                          <div className="flex-1">
                            <h4 className="font-semibold text-gray-900 dark:text-white">
                              {event.title}
                            </h4>
                            <p className="text-sm text-gray-600 dark:text-gray-400">
                              {event.description}
                            </p>
                          </div>
                        </div>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          {event.timestamp.toLocaleTimeString('en-US', {
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 mt-3 pt-3 border-t border-gray-200 dark:border-gray-700">
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          {event.contact.company}
                        </span>
                        <span className="text-xs text-gray-400">•</span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          {event.contact.title}
                        </span>
                      </div>
                    </GlassCard>
                  </div>
                );
              })}
            </div>
          </div>
        ))}

        {filteredEvents.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <div className="w-16 h-16 bg-gray-100 dark:bg-gray-800 rounded-full flex items-center justify-center mb-4">
              <Calendar className="w-8 h-8 text-gray-400" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
              No events found
            </h3>
            <p className="text-gray-500 dark:text-gray-400 max-w-sm">
              {events.length === 0
                ? 'No recorded activity yet. Events appear here as contacts are added, updated and engaged.'
                : 'Try adjusting your event type filters to see more activity.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
