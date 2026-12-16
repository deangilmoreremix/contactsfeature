import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { requireUserAi, keyRejectedResponse } from '../_shared/userKey.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

/**
 * AI Insights Edge Function
 *
 * Produces insights with the real model (OpenAI Responses API). It never returns canned or
 * random results: if the model call fails the caller gets an error.
 *
 * Request: { data: object, insightType?: 'contact' | 'engagement' | 'pipeline' | 'general' }
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const INSTRUCTIONS: Record<string, string> = {
  contact: 'You analyze a single CRM contact. Return JSON {"summary": string, "keyPoints": string[], "recommendations": string[], "score": number 0-100 or null}. Score only if the data supports it, otherwise null.',
  engagement: 'You analyze engagement data. Return JSON {"summary": string, "trends": string[], "recommendations": string[], "score": number 0-100 or null}.',
  pipeline: 'You analyze a sales pipeline. Return JSON {"summary": string, "bottlenecks": string[], "recommendations": string[], "score": number 0-100 or null}.',
  general: 'You analyze CRM data. Return JSON {"summary": string, "patterns": string[], "recommendations": string[], "score": number 0-100 or null}.',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Authentication required' }, 401)

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    )
    const { data: userData, error: userError } = await supabaseClient.auth.getUser()
    if (userError || !userData?.user) return json({ error: 'Authentication required' }, 401)

    const userAi = await requireUserAi(userData.user.id, corsHeaders)
    if (userAi instanceof Response) return userAi
    const openaiApiKey = userAi.apiKey

    const { data, insightType } = await req.json()
    if (!data || typeof data !== 'object') return json({ error: 'data is required' }, 400)

    const model = userAi.model
    const instructions = INSTRUCTIONS[insightType] ?? INSTRUCTIONS.general

    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${openaiApiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        instructions: `${instructions} Use only the provided data; never invent facts. Respond with valid JSON only.`,
        input: JSON.stringify(data),
        text: { format: { type: 'json_object' } },
        max_output_tokens: 1500,
      }),
    })

    if (response.status === 401) return keyRejectedResponse(corsHeaders)
    if (!response.ok) {
      console.error('OpenAI error', response.status)
      return json({ error: 'AI request failed' }, 502)
    }

    const result = await response.json()
    const text = (result.output ?? [])
      .filter((item: any) => item.type === 'message')
      .flatMap((item: any) => item.content ?? [])
      .filter((part: any) => part.type === 'output_text')
      .map((part: any) => part.text ?? '')
      .join('')

    let insights
    try {
      insights = JSON.parse(text)
    } catch {
      return json({ error: 'AI returned an invalid response' }, 502)
    }

    return json({ ...insights, model })
  } catch (error) {
    console.error('ai-insights failed', error)
    return json({ error: 'Failed to generate insights' }, 400)
  }
})
