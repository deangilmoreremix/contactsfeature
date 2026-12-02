const { supabase } = require('./_supabaseClient');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { validateContactId, parseBody } = require('./_validation');
const { fetchWithTimeout } = require('./_fetchWithRetry');
const { serverError } = require('./_errors');
const { createLogger, generateCorrelationId } = require('./_logger');
const { getGTMPrompt } = require('./_gtmPrompts');

const log = createLogger('video-call-scheduler');

const ZOOM_CLIENT_ID = process.env.ZOOM_CLIENT_ID;
const ZOOM_CLIENT_SECRET = process.env.ZOOM_CLIENT_SECRET;
const ZOOM_ACCOUNT_ID = process.env.ZOOM_ACCOUNT_ID;

const ZOOM_TIMEOUT_MS = 10000;
const PLATFORMS = new Set(['zoom']);
const MAX_TITLE = 200;
const MIN_DURATION = 5;
const MAX_DURATION = 480;
const MAX_FUTURE_DAYS = 365;

exports.handler = withAuthQuota(async (event, user) => {
  log.setCorrelationId(generateCorrelationId());

  const body = parseBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  const { contactId, platform, title, startTime, duration } = body;
  const idErr = validateContactId(contactId);
  if (idErr) return errorResponse(400, idErr);

  if (platform !== undefined && platform !== null && (typeof platform !== 'string' || !PLATFORMS.has(platform.toLowerCase()))) {
    return errorResponse(400, `platform must be one of: ${[...PLATFORMS].join(', ')}`);
  }
  if (title !== undefined && title !== null && (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE || /[\r\n]/.test(title))) {
    return errorResponse(400, `title must be a single-line string of at most ${MAX_TITLE} characters`);
  }
  let durationMinutes = 30;
  if (duration !== undefined && duration !== null) {
    if (!Number.isInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) {
      return errorResponse(400, `duration must be a whole number of minutes between ${MIN_DURATION} and ${MAX_DURATION}`);
    }
    durationMinutes = duration;
  }
  let startIso = null;
  if (startTime !== undefined && startTime !== null) {
    const when = typeof startTime === 'string' ? new Date(startTime) : null;
    if (!when || Number.isNaN(when.getTime())) return errorResponse(400, 'startTime must be an ISO 8601 date-time');
    const now = Date.now();
    if (when.getTime() < now - 60 * 1000) return errorResponse(400, 'startTime must be in the future');
    if (when.getTime() > now + MAX_FUTURE_DAYS * 86400000) return errorResponse(400, `startTime must be within ${MAX_FUTURE_DAYS} days`);
    startIso = when.toISOString();
  }

  try {
    const { data: contact, error: contactError } = await supabase
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (contactError) return serverError('video-call-scheduler', contactError, { message: 'Failed to load contact' });
    if (!contact) return errorResponse(404, 'Contact not found');

    const contactName = `${contact.firstname || ''} ${contact.lastname || ''}`.trim() || 'there';
    const company = contact.company || 'their company';
    const email = contact.email;

    const gtmPrompt = await getGTMPrompt('video-call-scheduler', contact.industry);
    const gtmBlock = gtmPrompt 
      ? `Use this proven meeting scheduling framework as your guide:\n${gtmPrompt}\n\n---\n\n`
      : '';

    let meetingDetails = null;
    let gtmPromptUsed = !!gtmPrompt;

    if (platform && title && startIso) {
      if (platform.toLowerCase() === 'zoom') {
        meetingDetails = await scheduleZoomMeeting({ title, startTime: startIso, duration: durationMinutes, participants: [email] });
      }
    }

    const response = {
      contactId,
      platform: platform || 'zoom',
      meetingTitle: title || `Meeting with ${contactName}`,
      scheduledTime: startIso,
      duration: durationMinutes,
      joinUrl: meetingDetails?.joinUrl || null,
      gtmPromptUsed,
      contactName,
      company,
      scheduledAt: new Date().toISOString(),
    };

    log.info('Video call scheduled', { contactId, platform, gtmPromptUsed });

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify(response),
    };
  } catch (error) {
    return serverError('video-call-scheduler', error, { message: 'Video call scheduling failed' });
  }
}, { keys: () => null }); // no provider call: no BYOK key needed

async function scheduleZoomMeeting(meetingData) {
  try {
    if (!ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET || !ZOOM_ACCOUNT_ID) {
      return { joinUrl: null, error: 'Zoom not configured' };
    }

    const tokenResponse = await fetchWithTimeout('https://zoom.us/oauth/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${Buffer.from(`${ZOOM_CLIENT_ID}:${ZOOM_CLIENT_SECRET}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=account_credentials&account_id=' + encodeURIComponent(ZOOM_ACCOUNT_ID)
    }, ZOOM_TIMEOUT_MS);

    if (!tokenResponse.ok) {
      return { joinUrl: null, error: 'Failed to get Zoom token' };
    }

    const tokenData = await tokenResponse.json();
    const accessToken = tokenData.access_token;

    const meetingResponse = await fetchWithTimeout('https://api.zoom.us/v2/users/me/meetings', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        topic: String(meetingData.title).slice(0, MAX_TITLE),
        type: 2,
        start_time: new Date(meetingData.startTime).toISOString(),
        duration: meetingData.duration || 30,
        timezone: 'UTC',
        settings: { host_video: true, participant_video: true, join_before_host: false }
      })
    }, ZOOM_TIMEOUT_MS);

    if (!meetingResponse.ok) {
      return { joinUrl: null, error: 'Failed to create Zoom meeting' };
    }

    const zoomMeeting = await meetingResponse.json();
    return { id: zoomMeeting.id.toString(), joinUrl: zoomMeeting.join_url };
  } catch (error) {
    return { joinUrl: null, error: 'Zoom request failed' };
  }
}
