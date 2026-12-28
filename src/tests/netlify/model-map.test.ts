// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const map = require(path.resolve(process.cwd(), 'netlify/functions/_modelMap.js'));

describe('_modelMap (the API has no gpt-5.2-thinking / gpt-5.2-instant)', () => {
  it('resolves the tier names to gpt-5.2 with a reasoning effort', () => {
    expect(map.resolveApiModel('gpt-5.2-thinking')).toEqual({ model: 'gpt-5.2', effort: 'medium' });
    expect(map.resolveApiModel('gpt-5.2-instant')).toEqual({ model: 'gpt-5.2', effort: 'none' });
  });

  it('passes real ids through untouched', () => {
    expect(map.resolveApiModel('gpt-5.2')).toEqual({ model: 'gpt-5.2' });
    expect(map.resolveApiModel('gpt-5.2-pro')).toEqual({ model: 'gpt-5.2-pro' });
  });

  it('rewrites a Responses payload without overriding an explicit effort', () => {
    expect(map.applyResponsesModel({ model: 'gpt-5.2-instant' })).toEqual({
      model: 'gpt-5.2',
      reasoning: { effort: 'none' },
    });
    expect(map.applyResponsesModel({ model: 'gpt-5.2-thinking', reasoning: { effort: 'high' } })).toEqual({
      model: 'gpt-5.2',
      reasoning: { effort: 'high' },
    });
    expect(map.applyResponsesModel({ model: 'gpt-5.2' })).toEqual({ model: 'gpt-5.2' });
  });

  it('rewrites a Chat Completions payload with reasoning_effort', () => {
    expect(map.applyChatModel({ model: 'gpt-5.2-thinking' })).toEqual({
      model: 'gpt-5.2',
      reasoning_effort: 'medium',
    });
    expect(map.chatModelFields('gpt-5.2-instant')).toEqual({ model: 'gpt-5.2', reasoning_effort: 'none' });
    expect(map.responsesModelFields('gpt-5.2')).toEqual({ model: 'gpt-5.2' });
  });
});

describe('jsonInput (json_object needs the word "json" in the input, not the instructions)', () => {
  const { jsonInput } = require(path.resolve(process.cwd(), 'netlify/functions/_responsesText.js'));

  it('appends a JSON reminder when the input lacks the word', () => {
    expect(jsonInput('Analyze this deal')).toMatch(/Analyze this deal\n\nRespond with a single valid JSON object\./);
  });

  it('leaves input that already mentions JSON untouched', () => {
    expect(jsonInput('Return JSON with a score')).toBe('Return JSON with a score');
  });

  it.each([
    'adaptive-playbook',
    'communication-optimization',
    'deal-health-analysis',
    'discovery-questions',
    'email-analyzer',
    'lead-nurturing',
    'sales-forecasting',
  ])('%s sends its input through jsonInput', (name) => {
    const src = fs.readFileSync(path.resolve(process.cwd(), `netlify/functions/${name}.js`), 'utf8');
    expect(src).toContain("jsonInput(userPrompt)");
  });
});

describe('every request builder maps the tier names', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf8');
  const builders = [
    'netlify/functions/_aiJson.js',
    'netlify/functions/_fetchWithRetry.js',
    'netlify/functions/_openaiClient.js',
    'netlify/functions/ai-proxy.js',
    'netlify/functions/adaptive-playbook.js',
    'netlify/functions/communication-optimization.js',
    'netlify/functions/deal-health-analysis.js',
    'netlify/functions/discovery-questions.js',
    'netlify/functions/email-analyzer.js',
    'netlify/functions/lead-nurturing.js',
    'netlify/functions/sales-forecasting.js',
    'netlify/functions/run-ae-agent.js',
  ];

  it.each(builders)('%s uses _modelMap', (file) => {
    expect(read(file)).toContain('_modelMap');
  });

  it('no other netlify function calls the chat/responses endpoints directly', () => {
    const dir = path.resolve(process.cwd(), 'netlify/functions');
    const offenders = fs
      .readdirSync(dir)
      .filter((f) => /\.(js|cjs)$/.test(f))
      .filter((f) => /api\.openai\.com\/v1\/(responses|chat\/completions)|responses\.create\(|chat\.completions\.create\(/.test(
        fs.readFileSync(path.join(dir, f), 'utf8'),
      ))
      .filter((f) => !builders.some((b) => b.endsWith(`/${f}`)));
    expect(offenders).toEqual([]);
  });

  it('the edge model helper resolves the tier names', () => {
    const src = read('supabase/functions/_shared/model.ts');
    expect(src).toContain('"gpt-5.2-thinking": "gpt-5.2"');
    expect(src).toContain('"gpt-5.2-instant": "gpt-5.2"');
    expect(read('supabase/functions/_shared/userKey.ts')).toContain('toApiModel(pickModel(');
  });
});
