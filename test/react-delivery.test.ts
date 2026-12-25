import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuoteEngine } from '../src/components/ReactQuoteWidget';
import type { QuoteSchema, QuoteSubmission } from '../src/core/types';

const SOURCE_LABEL = 'react-delivery-test';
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

const SCHEMA: QuoteSchema = {
  id: 'react-delivery-contract',
  name: 'React delivery contract',
  pricing: { baseFee: 100, currency: 'USD', currencySymbol: '$' },
  steps: [],
  leadForm: { enabled: true },
};

type QuoteEngine = ReturnType<typeof useQuoteEngine>;

function expectSubmissionIdentity(submission: QuoteSubmission) {
  expect(submission.quoteId).toMatch(/^NYM-/);
  expect(submission.quote.quoteId).toBe(submission.quoteId);
  expect(submission.schemaId).toBe(SCHEMA.id);
  expect(Number.isNaN(Date.parse(submission.submittedAt))).toBe(false);
  expect(submission.attribution).toMatchObject({ source_label: SOURCE_LABEL });
  expect(submission.attribution.session_id).toEqual(expect.any(String));
  expect(submission.lead).toEqual(expect.objectContaining(COMPLETE_LEAD));
}

describe('useQuoteEngine delivery receipts', () => {
  let container: HTMLDivElement;
  let root: Root;
  let engine: QuoteEngine;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    function Probe() {
      engine = useQuoteEngine(SCHEMA);
      return null;
    }

    await act(async () => {
      root.render(React.createElement(Probe));
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('returns an accepted receipt and preserves the quote and lead after a 2xx webhook response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    vi.stubGlobal('fetch', fetchMock);
    let submission: QuoteSubmission | undefined;

    await act(async () => {
      submission = await engine.submitLead(COMPLETE_LEAD, {
        webhookUrl: 'https://example.test/lead',
        sourceLabel: SOURCE_LABEL,
      });
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(submission).toBeDefined();
    expectSubmissionIdentity(submission!);
    expect(submission?.delivery).toMatchObject({
      status: 'accepted',
      channel: 'webhook',
      httpStatus: 204,
      ok: true,
    });
    expect(engine.deliveryReceipt).toEqual(submission?.delivery);
  });

  it.each([400, 500])('returns a rejected receipt and preserves the local submission on webhook HTTP %s', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    let submission: QuoteSubmission | undefined;

    await act(async () => {
      submission = await engine.submitLead(COMPLETE_LEAD, {
        webhookUrl: 'https://example.test/lead',
        sourceLabel: SOURCE_LABEL,
      });
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSubmissionIdentity(submission!);
    expect(submission?.delivery).toMatchObject({
      status: 'rejected',
      channel: 'webhook',
      httpStatus: status,
      ok: false,
    });
    expect(engine.deliveryReceipt).toEqual(submission?.delivery);
    expect(warnSpy).toHaveBeenCalledOnce();
  });

  it('returns a failed receipt and preserves the local submission when webhook transport rejects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('synthetic network failure'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    let submission: QuoteSubmission | undefined;

    await act(async () => {
      submission = await engine.submitLead(COMPLETE_LEAD, {
        webhookUrl: 'https://example.test/lead',
        sourceLabel: SOURCE_LABEL,
      });
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSubmissionIdentity(submission!);
    expect(submission?.delivery).toMatchObject({ status: 'failed', channel: 'webhook', ok: false });
    expect(submission?.delivery?.httpStatus).toBeUndefined();
    expect(engine.deliveryReceipt).toEqual(submission?.delivery);
    expect(warnSpy).toHaveBeenCalledOnce();
  });

  it('returns a callback-only receipt and preserves the local submission without a webhook', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    let submission: QuoteSubmission | undefined;

    await act(async () => {
      submission = await engine.submitLead(COMPLETE_LEAD, { sourceLabel: SOURCE_LABEL });
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expectSubmissionIdentity(submission!);
    expect(submission?.delivery).toMatchObject({ status: 'callback_only', channel: 'callback' });
    expect(engine.deliveryReceipt).toEqual(submission?.delivery);
  });

  it('clears the delivery receipt and last submission on reset', async () => {
    await act(async () => {
      await engine.submitLead(COMPLETE_LEAD, { sourceLabel: SOURCE_LABEL });
    });
    expect(engine.deliveryReceipt?.status).toBe('callback_only');
    expect(engine.lastSubmission).not.toBeNull();

    await act(async () => {
      engine.reset();
    });

    expect(engine.deliveryReceipt).toBeNull();
    expect(engine.lastSubmission).toBeNull();
    expect(engine.isSubmitted).toBe(false);
  });
  it('blocks a concurrent same-render submit without exposing another lead receipt', async () => {
    let resolveFirst!: (response:{ok:boolean;status:number})=>void;
    const response=new Promise<{ok:boolean;status:number}>(resolve=>{resolveFirst=resolve;});
    const fetchMock=vi.fn().mockReturnValueOnce(response).mockResolvedValue({ok:true,status:204});
    vi.stubGlobal('fetch',fetchMock);
    let first!:Promise<QuoteSubmission>;
    let duplicate!:Promise<unknown>;
    act(()=>{
      first=engine.submitLead(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'});
      duplicate=engine.submitLead({...COMPLETE_LEAD,email:'other@example.test'},{webhookUrl:'https://example.test/lead'}).catch(e=>e);
    });
    await act(async()=>{resolveFirst({ok:true,status:204});await first;});
    expect(await duplicate).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(engine.lastSubmission?.lead.email).toBe(COMPLETE_LEAD.email);
  });
  it('does not restore old receipt after reset or allow overlapping new dispatch', async()=>{
    let resolveFirst!: (response:{ok:boolean;status:number})=>void;
    const response=new Promise<{ok:boolean;status:number}>(resolve=>{resolveFirst=resolve;});
    const fetchMock=vi.fn().mockReturnValueOnce(response).mockResolvedValue({ok:true,status:204});
    vi.stubGlobal('fetch',fetchMock);
    let first!: Promise<QuoteSubmission>;
    let blocked!: Promise<unknown>;
    act(()=>{first=engine.submitLead(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'});engine.reset();});
    act(()=>{blocked=engine.submitLead({...COMPLETE_LEAD,email:'second@example.test'},{webhookUrl:'https://example.test/lead'}).catch(e=>e);});
    await act(async()=>{resolveFirst({ok:true,status:202});await first;await blocked;});
    expect(await blocked).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect((await first).delivery?.httpStatus).toBe(202);
    expect(engine.deliveryReceipt).toBeNull();
    expect(engine.lastSubmission).toBeNull();
    expect(engine.isSubmitted).toBe(false);
    expect(engine.isSubmitting).toBe(false);
    await act(async()=>{await engine.submitLead({...COMPLETE_LEAD,email:'second@example.test'},{webhookUrl:'https://example.test/lead'});});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(engine.deliveryReceipt?.httpStatus).toBe(204);
  });
  it('old render closure cannot dispatch after reset; successful current generation cannot repeat',async()=>{
    const fetchMock=vi.fn().mockResolvedValue({ok:true,status:204});
    vi.stubGlobal('fetch',fetchMock);
    const old=engine.submitLead;
    await act(async()=>{await engine.submitLead(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'});});
    await expect(engine.submitLead(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'})).rejects.toThrow('quote submission');
    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async()=>{engine.reset();});
    await expect(old(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'})).rejects.toThrow('earlier generation');
    expect(fetchMock).toHaveBeenCalledOnce();
    await act(async()=>{await engine.submitLead(COMPLETE_LEAD,{webhookUrl:'https://example.test/lead'});});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
