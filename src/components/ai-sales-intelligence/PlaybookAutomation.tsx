import React from 'react';
import { Zap } from 'lucide-react';

export interface AutomationStep {
  step: number;
  channel: string;
  delayDays: number;
  action: string;
}

export interface PlaybookAutomationData {
  recommendedActions?: string[];
  automationSequence?: AutomationStep[];
  triggers?: string[];
  conditions?: string[];
  successMetrics?: string[];
  fallbackActions?: string[];
}

const LISTS: Array<{ key: Exclude<keyof PlaybookAutomationData, 'automationSequence'>; title: string }> = [
  { key: 'recommendedActions', title: 'Recommended actions' },
  { key: 'triggers', title: 'Triggers' },
  { key: 'conditions', title: 'Conditions' },
  { key: 'successMetrics', title: 'Success metrics' },
  { key: 'fallbackActions', title: 'Fallback actions' },
];

/** Renders the automation parts of a generated playbook; renders nothing when the model returned none of them. */
export const PlaybookAutomation: React.FC<{ data: PlaybookAutomationData }> = ({ data }) => {
  const lists = LISTS.filter((l) => (data[l.key] || []).length > 0);
  const sequence = data.automationSequence || [];
  if (!lists.length && !sequence.length) return null;

  return (
    <div className="mb-6" data-testid="playbook-automation">
      <h3 className="text-lg font-medium text-gray-900 dark:text-white mb-4 flex items-center gap-2">
        <Zap className="w-5 h-5 text-blue-600" /> Automation
      </h3>
      {sequence.length > 0 && (
        <ol className="mb-4 space-y-2">
          {sequence.map((s, i) => (
            <li key={i} className="p-3 bg-gray-50 dark:bg-gray-800 rounded-lg text-sm text-gray-700 dark:text-gray-300">
              <span className="font-medium text-gray-900 dark:text-white">Step {s.step || i + 1}</span>
              <span className="mx-2 text-xs px-2 py-1 rounded-full bg-blue-50 text-blue-600">{s.channel}</span>
              <span className="text-xs text-gray-500">{s.delayDays > 0 ? `after ${s.delayDays} day${s.delayDays === 1 ? '' : 's'}` : 'immediately'}</span>
              <div className="mt-1">{s.action}</div>
            </li>
          ))}
        </ol>
      )}
      {lists.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {lists.map((l) => (
            <div key={l.key} className="p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
              <h4 className="text-sm font-medium text-gray-900 dark:text-white mb-2">{l.title}</h4>
              <ul className="list-disc ml-5 space-y-1 text-sm text-gray-700 dark:text-gray-300">
                {(data[l.key] || []).map((t, i) => <li key={i}>{t}</li>)}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
