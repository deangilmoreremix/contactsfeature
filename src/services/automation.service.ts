/**
 * Contact Automation Service
 * Handles automated workflows and triggers for contact management
 */

import { contactAPI } from './contact-api.service';
import { logger } from './logger.service';
import { authedFetch } from '../utils/authedFetch';
import { supabase } from '../lib/supabase';
import { Contact } from '../types';
import { ContactAutomation, AutomationExecution } from '../types/automation';

/** One step of a per-contact rule, stored inside the `actions` jsonb column. */
export interface ContactAutomationAction {
  id: string;
  type: string;
  description: string;
  delay?: string;
  template?: string;
  config?: unknown;
  isActive?: boolean;
}

/** A per-contact automation rule as edited in the Automation panel. */
export interface ContactAutomationRule {
  id: string;
  name: string;
  description: string;
  trigger: string;
  actions: ContactAutomationAction[];
  isActive: boolean;
  lastTriggered?: string | undefined;
  triggerCount: number;
  successRate: number;
  category?: string | undefined;
  tags?: string[] | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

interface ContactAutomationRow {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  tags: string[] | null;
  trigger: { text?: string } | null;
  actions: ContactAutomationRule['actions'] | null;
  enabled: boolean;
  stats: { triggerCount?: number; successRate?: number; lastTriggered?: string } | null;
  created_at: string;
  updated_at: string;
}

export function rowToContactRule(row: ContactAutomationRow): ContactAutomationRule {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    trigger: row.trigger?.text ?? '',
    actions: row.actions ?? [],
    isActive: row.enabled,
    lastTriggered: row.stats?.lastTriggered,
    triggerCount: row.stats?.triggerCount ?? 0,
    successRate: row.stats?.successRate ?? 0,
    category: row.category ?? undefined,
    tags: row.tags ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function ruleToRowFields(rule: Omit<ContactAutomationRule, 'id'>) {
  return {
    name: rule.name,
    description: rule.description,
    category: rule.category ?? null,
    tags: rule.tags ?? [],
    trigger: { text: rule.trigger },
    actions: rule.actions,
    enabled: rule.isActive,
    stats: {
      triggerCount: rule.triggerCount,
      successRate: rule.successRate,
      ...(rule.lastTriggered ? { lastTriggered: rule.lastTriggered } : {}),
    },
    updated_at: new Date().toISOString(),
  };
}

const CONTACT_AUTOMATION_COLUMNS =
  'id, name, description, category, tags, trigger, actions, enabled, stats, created_at, updated_at';

export class AutomationService {
  private static instance: AutomationService;

  static getInstance(): AutomationService {
    if (!AutomationService.instance) {
      AutomationService.instance = new AutomationService();
    }
    return AutomationService.instance;
  }

  /**
   * Process contact automation based on trigger and conditions
   */
  async processContactAutomation(
    contact: Contact,
    trigger: string,
    changedFields?: string[]
  ): Promise<void> {
    try {
      // Get active automations for this trigger
      const automations = await this.getActiveAutomations(trigger);

      for (const automation of automations) {
        if (await this.evaluateConditions(contact, automation, changedFields)) {
          await this.executeActions(contact, automation);
        }
      }
    } catch (error) {
      logger.error('Automation processing failed', error as Error, {
        contactId: contact.id,
        trigger
      });
    }
  }

  /**
   * Evaluate automation conditions
   */
  private async evaluateConditions(
    contact: Contact,
    automation: ContactAutomation,
    changedFields?: string[]
  ): Promise<boolean> {
    for (const condition of automation.conditions) {
      // Check if condition is relevant for this trigger
      if (changedFields && !changedFields.includes(condition.field)) {
        continue;
      }

      const fieldValue = (contact as any)[condition.field];
      const conditionMet = this.evaluateCondition(fieldValue, condition);

      if (!conditionMet) {
        return false;
      }
    }
    return true;
  }

  /**
   * Evaluate individual condition
   */
  private evaluateCondition(fieldValue: any, condition: any): boolean {
    switch (condition.operator) {
      case 'equals':
        return fieldValue === condition.value;
      case 'contains':
        return String(fieldValue).toLowerCase().includes(String(condition.value).toLowerCase());
      case 'greater_than':
        return Number(fieldValue) > Number(condition.value);
      case 'less_than':
        return Number(fieldValue) < Number(condition.value);
      case 'is_empty':
        return !fieldValue || fieldValue === '';
      case 'is_not_empty':
        return fieldValue && fieldValue !== '';
      default:
        return false;
    }
  }

  /**
   * Execute automation actions
   */
  private async executeActions(contact: Contact, automation: ContactAutomation): Promise<void> {
    for (const action of automation.actions) {
      try {
        await this.executeAction(contact, action);
      } catch (error) {
        logger.error('Automation action failed', error as Error, {
          contactId: contact.id,
          automationId: automation.id,
          actionType: action.type
        });
      }
    }
  }

  /**
   * Execute individual action
   */
  private async executeAction(contact: Contact, action: any): Promise<void> {
    switch (action.type) {
      case 'update_field':
        await contactAPI.updateContact(contact.id, { [action.config.field]: action.config.value });
        break;
      case 'send_email':
        await this.sendEmail(contact, action.config);
        break;
      case 'send_notification':
        await this.sendNotification(contact, action.config);
        break;
      case 'create_task':
        await this.createTask(contact, action.config);
        break;
      case 'webhook':
        await this.callWebhook(contact, action.config);
        break;
      case 'api_call':
        await this.callExternalAPI(contact, action.config);
        break;
    }
  }

  // Action implementations
  private async sendEmail(contact: Contact, config: any): Promise<void> {
    const response = await authedFetch('/.netlify/functions/send-contact-email', {
      method: 'POST',
      body: JSON.stringify({
        contact,
        templateId: config.templateId,
        automationId: config.automationId
      })
    });

    if (!response.ok) {
      const detail = await response.json().catch(() => null) as { error?: string } | null;
      throw new Error(detail?.error || `Email sending failed (${response.status})`);
    }
  }

  private async sendNotification(contact: Contact, config: any): Promise<void> {
    // Implementation for notifications
    logger.info('Sending notification', { contactId: contact.id, config });
  }

  private async createTask(contact: Contact, config: any): Promise<void> {
    // Implementation for task creation
    logger.info('Creating task', { contactId: contact.id, config });
  }

  private async callWebhook(contact: Contact, config: any): Promise<void> {
    await fetch(config.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'contact_automation',
        contact,
        automation: config.automationId
      })
    });
  }

  private async callExternalAPI(contact: Contact, config: any): Promise<void> {
    // Implementation for external API calls
    logger.info('Calling external API', { contactId: contact.id, config });
  }

  // CRUD operations for automations
  async getActiveAutomations(_trigger?: string): Promise<ContactAutomation[]> {
    // Implementation to fetch active automations
    // This would typically fetch from a database
    return [];
  }

  async createAutomation(automation: Omit<ContactAutomation, 'id' | 'createdAt' | 'updatedAt'>): Promise<ContactAutomation> {
    // Implementation to create automation
    const newAutomation: ContactAutomation = {
      ...automation,
      id: `automation_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    logger.info('Automation created', { automationId: newAutomation.id });
    return newAutomation;
  }

  async updateAutomation(id: string, updates: Partial<ContactAutomation>): Promise<ContactAutomation> {
    // Implementation to update automation
    logger.info('Automation updated', { automationId: id, updates: Object.keys(updates) });
    return {} as ContactAutomation;
  }

  async deleteAutomation(id: string): Promise<void> {
    // Implementation to delete automation
    logger.info('Automation deleted', { automationId: id });
  }

  // Per-contact rules persisted in the contact_automations table (RLS scopes rows to the caller)
  async listContactAutomations(contactId: string): Promise<ContactAutomationRule[]> {
    const { data, error } = await supabase
      .from('contact_automations')
      .select(CONTACT_AUTOMATION_COLUMNS)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as ContactAutomationRow[]).map(rowToContactRule);
  }

  async createContactAutomation(
    contactId: string,
    rule: Omit<ContactAutomationRule, 'id'>
  ): Promise<ContactAutomationRule> {
    const { data, error } = await supabase
      .from('contact_automations')
      .insert({ contact_id: contactId, ...ruleToRowFields(rule) } as never)
      .select(CONTACT_AUTOMATION_COLUMNS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('Automation was not saved');
    return rowToContactRule(data as unknown as ContactAutomationRow);
  }

  async saveContactAutomation(rule: ContactAutomationRule): Promise<ContactAutomationRule> {
    const { id, ...rest } = rule;
    const { data, error } = await supabase
      .from('contact_automations')
      .update(ruleToRowFields(rest) as never)
      .eq('id', id)
      .select(CONTACT_AUTOMATION_COLUMNS)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('Automation not found');
    return rowToContactRule(data as unknown as ContactAutomationRow);
  }

  async setContactAutomationEnabled(id: string, enabled: boolean): Promise<void> {
    const { error } = await supabase
      .from('contact_automations')
      .update({ enabled, updated_at: new Date().toISOString() } as never)
      .eq('id', id);
    if (error) throw new Error(error.message);
  }

  async deleteContactAutomation(id: string): Promise<void> {
    const { error } = await supabase.from('contact_automations').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  /**
   * Get automation execution history
   */
  async getAutomationHistory(_contactId?: string): Promise<AutomationExecution[]> {
    // Implementation to fetch automation execution history
    return [];
  }
}

export const automationService = AutomationService.getInstance();
