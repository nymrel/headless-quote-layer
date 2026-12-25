import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NymrelQuoteWidget } from '../src/components/QuoteWidget';
import type { LeadFormConfig, QuoteSchema, QuoteSubmission, WidgetCallbacks } from '../src/core/types';

const SOURCE_LABEL = 'lead-contract-test';
const COMPLETE_LEAD = {
  name: 'Alex Example',
  email: 'alex@example.com',
  phone: '(555) 123-4567',
  address: '123 Example Lane',
  zipCode: '98101',
  preferredDate: '2026-09-10',
  preferredTime: 'morning',
  notes: 'Please send the estimate.',
};

function schema(overrides: Partial<LeadFormConfig> = {}): QuoteSchema {
  return {
    id: 'lead-contract',
    name: 'Lead delivery contract',
    pricing: { baseFee: 100, currency: 'USD', currencySymbol: '$' },
    steps: [],
    leadForm: {
      enabled: true,
      requirePhone: false,
      requireAddress: false,
      ...overrides,
    },
  };
}

function createWidget(
  leadForm: Partial<LeadFormConfig> = {},
  options: { webhookUrl?: string; callbacks?: WidgetCallbacks } = {},
): { target: HTMLDivElement; widget: NymrelQuoteWidget } {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const widget = new NymrelQuoteWidget(target, {
    schema: schema(leadForm),
    callbacks: options.callbacks,
    sourceLabel: SOURCE_LABEL,
    webhookUrl: options.webhookUrl,
    useShadowDom: false,
  });
  return { target, widget };
}

function expectSubmissionIdentity(submission: QuoteSubmission | null): asserts submission is QuoteSubmission {
  expect(submission).not.toBeNull();
  if (!submission) throw new Error('Expected a locally available submission');

  expect(submission.quoteId).toMatch(/^NYM-/);
  expect(submission.quote.quoteId).toBe(submission.quoteId);
  expect(submission.schemaId).toBe('lead-contract');
  expect(submission.submittedAt).toEqual(expect.any(String));
  expect(Number.isNaN(Date.parse(submission.submittedAt))).toBe(false);
  expect(submission.attribution).toMatchObject({ source_label: SOURCE_LABEL });
  expect(submission.attribution.session_id).toEqual(expect.any(String));
  expect(submission.lead).toEqual(expect.objectContaining(COMPLETE_LEAD));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lead validation contract', () => {
  it('rejects an overlong adversarial email before delivery', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { widget } = createWidget({}, { webhookUrl: 'https://example.test/lead' });
    expect(await widget.submitLead({ name: 'Alex', email: '!@!.' + '!.'.repeat(10000) })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('accepts an ordinary email address', async () => {
    const { widget } = createWidget();
    const submission = await widget.submitLead({
      name: COMPLETE_LEAD.name,
      email: COMPLETE_LEAD.email,
    });

    expect(submission).not.toBeNull();
    expect(submission?.lead.email).toBe(COMPLETE_LEAD.email);
  });

  it('accepts the supported 10-digit phone format when required', async () => {
    const { widget } = createWidget({ requirePhone: true });
    const submission = await widget.submitLead({
      name: COMPLETE_LEAD.name,
      email: COMPLETE_LEAD.email,
      phone: COMPLETE_LEAD.phone,
    });

    expect(submission).not.toBeNull();
    expect(submission?.lead.phone).toBe(COMPLETE_LEAD.phone);
  });

  it('rejects an invalid email before attempting delivery', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { widget } = createWidget({}, { webhookUrl: 'https://example.test/lead' });

    expect(await widget.submitLead({ name: COMPLETE_LEAD.name, email: 'invalid-email' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('lead delivery contract', () => {
  it.each([400, 404, 500])('keeps the local submission and records rejection on webhook HTTP %s', async (status) => {
    const onError = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status, statusText: 'Synthetic failure' });
    vi.stubGlobal('fetch', fetchMock);
    const { target, widget } = createWidget({}, {
      webhookUrl: 'https://example.test/lead',
      callbacks: { onError },
    });

    const submission = await widget.submitLead(COMPLETE_LEAD);

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSubmissionIdentity(submission);
    expect(submission.delivery).toMatchObject({
      status: 'rejected',
      channel: 'webhook',
      httpStatus: status,
      ok: false,
    });
    expect(widget.getLastDeliveryReceipt()).toEqual(submission.delivery);
    expect(onError).not.toHaveBeenCalled();
    expect(target.textContent).toContain(`declined this quote (HTTP ${status})`);
    expect(target.textContent).not.toMatch(/dispatched to your email|saved and confirmed/i);
  });

  it('keeps the local submission and records a failed receipt when webhook transport rejects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('synthetic network failure'));
    vi.stubGlobal('fetch', fetchMock);
    const { target, widget } = createWidget({}, { webhookUrl: 'https://example.test/lead' });

    const submission = await widget.submitLead(COMPLETE_LEAD);

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSubmissionIdentity(submission);
    expect(submission.delivery).toMatchObject({ status: 'failed', channel: 'webhook', ok: false });
    expect(submission.delivery?.httpStatus).toBeUndefined();
    expect(target.textContent).toContain('could not reach the destination');
    expect(target.textContent).not.toMatch(/dispatched to your email|saved and confirmed/i);
  });

  it('records an accepted receipt only after a successful webhook response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204, statusText: 'No Content' });
    vi.stubGlobal('fetch', fetchMock);
    const { target, widget } = createWidget({}, { webhookUrl: 'https://example.test/lead' });

    const submission = await widget.submitLead(COMPLETE_LEAD);

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSubmissionIdentity(submission);
    expect(submission.delivery).toMatchObject({
      status: 'accepted',
      channel: 'webhook',
      httpStatus: 204,
      ok: true,
    });
    expect(target.textContent).toContain('Your quote was accepted by the destination.');
    expect(target.textContent).not.toMatch(/dispatched to your email|saved and confirmed/i);
  });

  it('records local-only capture when no delivery integration exists', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { target, widget } = createWidget();

    const submission = await widget.submitLead(COMPLETE_LEAD);

    expect(fetchMock).not.toHaveBeenCalled();
    expectSubmissionIdentity(submission);
    expect(submission.delivery).toMatchObject({ status: 'not_configured', channel: 'none' });
    expect(target.textContent).toContain('Local capture only: no delivery destination is configured');
    expect(target.textContent).not.toMatch(/dispatched to your email|saved and confirmed/i);
  });
});
it('single-flights the same widget generation and prevents different lead data reaching webhook while busy', async () => {
  let resolveFirst!: (response: {ok:boolean;status:number}) => void;
  const firstResponse = new Promise<{ok:boolean;status:number}>(resolve => { resolveFirst = resolve; });
  const fetchMock = vi.fn().mockReturnValueOnce(firstResponse).mockResolvedValue({ok:true,status:204});
  const onSubmit = vi.fn();
  vi.stubGlobal('fetch',fetchMock);
  const { widget } = createWidget({}, {webhookUrl:'https://example.test/lead',callbacks:{onSubmit}});
  const first=widget.submitLead(COMPLETE_LEAD);
  const duplicate=await widget.submitLead({...COMPLETE_LEAD,email:'other@example.test'});
  resolveFirst({ok:true,status:204});
  const receipt=await first;
  expect(duplicate).toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(receipt?.lead.email).toBe(COMPLETE_LEAD.email);
  expect(widget.getLastDeliveryReceipt()).toEqual(receipt?.delivery);
});
it('reset clears local generation and blocks new dispatch until old request settles without restoring old receipt', async () => {
  let resolveFirst!: (response: {ok:boolean;status:number}) => void;
  const firstResponse=new Promise<{ok:boolean;status:number}>(resolve=>{resolveFirst=resolve;});
  const fetchMock=vi.fn().mockReturnValueOnce(firstResponse).mockResolvedValue({ok:true,status:204});
  vi.stubGlobal('fetch',fetchMock);
  const {widget,target}=createWidget({}, {webhookUrl:'https://example.test/lead'});
  const old=widget.submitLead(COMPLETE_LEAD);
  widget.reset();
  expect(widget.getLastDeliveryReceipt()).toBeNull();
  const blocked=await widget.submitLead({...COMPLETE_LEAD,email:'second@example.test'});
  resolveFirst({ok:true,status:202});
  const prior=await old;
  expect(blocked).toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(prior?.delivery?.httpStatus).toBe(202);
  expect(widget.getLastDeliveryReceipt()).toBeNull();
  expect(target.textContent).not.toContain('Your quote was accepted');
  const next=await widget.submitLead({...COMPLETE_LEAD,email:'second@example.test'});
  expect(next?.delivery?.httpStatus).toBe(204);
  expect(widget.getLastDeliveryReceipt()).toEqual(next?.delivery);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('blocks callback reentrancy and post-completion repeat, preserves independently observed delivery receipt',async()=>{
  const fetchMock=vi.fn().mockResolvedValue({ok:true,status:204});
  vi.stubGlobal('fetch',fetchMock);
  let widget!: NymrelQuoteWidget;
  const onSubmit=vi.fn(async (submission:QuoteSubmission)=>{
    expect(await widget.submitLead({...COMPLETE_LEAD,email:'other@example.test'})).toBeNull();
    if(submission.delivery) submission.delivery.httpStatus=999;
  });
  ({widget}=createWidget({}, {webhookUrl:'https://example.test/lead',callbacks:{onSubmit}}));
  const first=await widget.submitLead(COMPLETE_LEAD);
  expect(first?.delivery?.httpStatus).toBe(204);
  expect(await widget.submitLead(COMPLETE_LEAD)).toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(onSubmit).toHaveBeenCalledOnce();
  widget.reset();
  expect((await widget.submitLead(COMPLETE_LEAD))?.delivery?.httpStatus).toBe(204);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('invalid input releases guard; reset during an active webhook skips obsolete callback but returns old actual receipt',async()=>{
  let resolveFirst!: (response:{ok:boolean;status:number})=>void;
  const response=new Promise<{ok:boolean;status:number}>(resolve=>{resolveFirst=resolve;});
  const fetchMock=vi.fn().mockReturnValueOnce(response);
  const onSubmit=vi.fn();
  vi.stubGlobal('fetch',fetchMock);
  const {widget,target}=createWidget({}, {webhookUrl:'https://example.test/lead',callbacks:{onSubmit}});
  expect(await widget.submitLead({name:'Test',email:'not-email'})).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  const current=widget.submitLead(COMPLETE_LEAD);
  expect(target.querySelector<HTMLInputElement>('#nym-lead-email')?.disabled).toBe(true);
  widget.reset();
  expect(widget.getLastDeliveryReceipt()).toBeNull();
  resolveFirst({ok:true,status:202});
  expect((await current)?.delivery?.httpStatus).toBe(202);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(widget.getLastDeliveryReceipt()).toBeNull();
});
