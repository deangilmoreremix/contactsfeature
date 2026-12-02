import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { EventType, eventBus } from "./eventBus";
import { autoValidateWebhook } from "./webhookValidation";

// Email provider webhook handlers
export async function handleEmailDeliveryWebhook(req: any): Promise<void> {
  try {
    const { message_id, status, timestamp } = req.body;
    
    // Validate signature (implementation depends on provider)
    if (!validateEmailWebhookSignature(req)) {
      logger.warn('Invalid email webhook signature');
      return;
    }

    // Normalize payload to internal event
    const eventPayload = {
      messageId: message_id,
      status,
      timestamp: new Date(timestamp),
      provider: 'agentmail' // or other provider
    };

    // Emit standardized event
    await eventBus.emit(EventType.MESSAGE_DELIVERED, eventPayload, `delivery_${message_id}`);

    // Update email status in database
    await supabase
      .from('emails')
      .update({ delivery_status: status, delivered_at: new Date(timestamp) })
      .eq('provider_message_id', message_id);

  } catch (error) {
    logger.error('Failed to handle email delivery webhook', { message: error instanceof Error ? error.message : 'unknown' });
    throw error;
  }
}

export async function handleEmailOpenWebhook(req: any): Promise<void> {
  try {
    const { message_id, timestamp, ip_address } = req.body;
    
    if (!validateEmailWebhookSignature(req)) {
      logger.warn('Invalid email webhook signature');
      return;
    }

    const eventPayload = {
      messageId: message_id,
      timestamp: new Date(timestamp),
      ipAddress: ip_address,
      provider: 'agentmail'
    };

    await eventBus.emit(EventType.MESSAGE_OPENED, eventPayload, `open_${message_id}`);

    await supabase
      .from('emails')
      .update({ open_status: true, opened_at: new Date(timestamp) })
      .eq('provider_message_id', message_id);

  } catch (error) {
    logger.error('Failed to handle email open webhook', { message: error instanceof Error ? error.message : 'unknown' });
    throw error;
  }
}

export async function handleEmailClickWebhook(req: any): Promise<void> {
  try {
    const { message_id, timestamp, url } = req.body;
    
    if (!validateEmailWebhookSignature(req)) {
      logger.warn('Invalid email webhook signature');
      return;
    }

    const eventPayload = {
      messageId: message_id,
      timestamp: new Date(timestamp),
      url,
      provider: 'agentmail'
    };

    await eventBus.emit(EventType.LINK_CLICKED, eventPayload, `click_${message_id}`);

    await supabase
      .from('emails')
      .update({ click_status: true, clicked_at: new Date(timestamp), clicked_url: url })
      .eq('provider_message_id', message_id);

  } catch (error) {
    logger.error('Failed to handle email click webhook', { message: error instanceof Error ? error.message : 'unknown' });
    throw error;
  }
}

export async function handleEmailReplyWebhook(req: any): Promise<void> {
  try {
    const { message_id, from_email, subject, body, timestamp } = req.body;
    
    if (!validateEmailWebhookSignature(req)) {
      logger.warn('Invalid email webhook signature');
      return;
    }

    const eventPayload = {
      messageId: message_id,
      fromEmail: from_email,
      subject,
      body,
      timestamp: new Date(timestamp),
      provider: 'agentmail'
    };

    await eventBus.emit(EventType.REPLY_RECEIVED, eventPayload, `reply_${message_id}`);

    await supabase
      .from('emails')
      .update({ 
        response_type: classifyResponseType(body),
        replied_at: new Date(timestamp),
        reply_body: body,
        reply_from: from_email
      })
      .eq('provider_message_id', message_id);

  } catch (error) {
    logger.error('Failed to handle email reply webhook', { message: error instanceof Error ? error.message : 'unknown' });
    throw error;
  }
}

/**
 * Verifies the provider signature of an incoming webhook with the real validators in ./webhookValidation.
 * Fails closed: a missing secret, missing signature, stale timestamp or unknown provider all reject the request.
 */
export function validateEmailWebhookSignature(req: any): boolean {
  try {
    const rawHeaders = req && req.headers ? req.headers : {};
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headers[k.toLowerCase()] = Array.isArray(v) ? (v as string[])[0] : (v as string | undefined);
    }
    const raw =
      typeof req?.rawBody === "string" ? req.rawBody
        : Buffer.isBuffer(req?.rawBody) ? req.rawBody.toString("utf8")
          : typeof req?.body === "string" ? req.body
            : req?.body !== undefined ? JSON.stringify(req.body) : "";
    return autoValidateWebhook({ headers, body: raw }).valid === true;
  } catch {
    return false;
  }
}

// Response type classification
function classifyResponseType(body: string): string {
  const lowerBody = body.toLowerCase();
  
  if (lowerBody.includes('unsubscribe') || lowerBody.includes('remove')) {
    return 'unsubscribe';
  }
  
  if (lowerBody.includes('not interested') || lowerBody.includes('not now')) {
    return 'negative';
  }
  
  if (lowerBody.includes('yes') || lowerBody.includes('interested') || lowerBody.includes('sure')) {
    return 'positive';
  }
  
  if (lowerBody.includes('how much') || lowerBody.includes('price') || lowerBody.includes('cost')) {
    return 'objection';
  }
  
  return 'neutral';
}

// Inbound message webhook handler
export async function handleInboundMessageWebhook(req: any): Promise<void> {
  try {
    if (!validateEmailWebhookSignature(req)) {
      logger.warn('Invalid inbound message webhook signature');
      return;
    }

    const { channel, from, to, message, timestamp, metadata } = req.body;
    
    // Normalize payload
    const eventPayload = {
      channel,
      from,
      to,
      message,
      timestamp: new Date(timestamp),
      metadata
    };

    // Emit appropriate event based on channel
    let eventType: EventType;
    switch (channel) {
      case 'email':
        eventType = EventType.REPLY_RECEIVED;
        break;
      case 'sms':
        eventType = EventType.REPLY_RECEIVED;
        break;
      case 'linkedin':
        eventType = EventType.REPLY_RECEIVED;
        break;
      case 'whatsapp':
        eventType = EventType.REPLY_RECEIVED;
        break;
      default:
        eventType = EventType.REPLY_RECEIVED;
    }

    await eventBus.emit(eventType, eventPayload, `inbound_${from}_${timestamp}`);

    // Update contact engagement
    await updateContactEngagement(from, channel, message, timestamp);

  } catch (error) {
    logger.error('Failed to handle inbound message webhook', { message: error instanceof Error ? error.message : 'unknown' });
    throw error;
  }
}

async function updateContactEngagement(from: string, channel: string, message: string, timestamp: string): Promise<void> {
  try {
    if (typeof from !== 'string' || !from || from.length > 320) {
      logger.warn('Inbound message without a usable sender', { channel });
      return;
    }

    // Two plain .eq() lookups instead of an interpolated .or() filter (the sender is attacker-controlled text).
    const columns = 'id, engagement_score, last_contacted';
    let contacts: any[] | null = null;
    let error: any = null;
    ({ data: contacts, error } = await supabase.from('contacts').select(columns).eq('email', from).limit(1));
    if (!error && (!contacts || contacts.length === 0)) {
      ({ data: contacts, error } = await supabase.from('contacts').select(columns).eq('phone', from).limit(1));
    }

    if (error || !contacts?.length) {
      logger.warn('Contact not found for inbound message', { channel });
      return;
    }

    const contact = contacts[0];
    
    // Update engagement score and last contacted
    const newEngagementScore = Math.min((contact.engagement_score || 0) + 5, 100); // Increase by 5 points
    
    await supabase
      .from('contacts')
      .update({
        engagement_score: newEngagementScore,
        last_contacted: new Date(timestamp)
      })
      .eq('id', contact.id);

    // Log engagement history
    await supabase
      .from('engagement_history')
      .insert({
        contact_id: contact.id,
        event_type: 'reply',
        event_value: typeof message === 'string' ? message.slice(0, 2000) : null,
        timestamp: new Date(timestamp),
        source: channel
      });

  } catch (error) {
    logger.error('Failed to update contact engagement', { channel, message: error instanceof Error ? error.message : 'unknown' });
  }
}