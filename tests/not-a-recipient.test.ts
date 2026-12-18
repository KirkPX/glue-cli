import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { run, tempHome } from './helpers/cli.js';
import { FakeGlue, message } from './helpers/fake-glue.js';

// For a thread this account is not in, Glue answers `node(id)` with a ThreadPreview, which has
// none of the Thread fields the CLI asks for. A deleted or made-up thread ID answers null.
const home = tempHome();
const glue = new FakeGlue({
  Thread: (v) => {
    if (v.threadId === 'thr_preview') return { node: { __typename: 'ThreadPreview' } };
    if (v.threadId === 'thr_missing') return { node: null };
    return {
      node: {
        __typename: 'Thread',
        id: v.threadId,
        subject: 'S',
        createdAt: '2026-01-01T00:00:00Z',
        threadType: 'thread',
        parentThread: null,
        replyToMessage: null,
        recipients: { edges: [], totalCount: 0 },
        messages: {
          edges: [{ node: message('msg_1', 'one') }],
          pageInfo: { hasNextPage: false, endCursor: null, hasPreviousPage: false, startCursor: null },
        },
      },
    };
  },
  SendMessage: (v) => ({
    sendMessage: {
      message: { ...message('msg_sent', v.input.message.text), threadID: v.input.threadID },
      thread: { id: v.input.threadID, subject: 'S', createdAt: '2026-01-01T00:00:00Z', replyToMessage: null },
    },
  }),
  RemoveThreadRecipients: (v) => ({
    removeThreadRecipients: { id: v.id, subject: 'S', recipients: { edges: [], totalCount: 0 } },
  }),
});
const opts = () => ({ home: home.home, apiUrl: glue.url });

beforeAll(() => glue.start());
afterAll(async () => {
  await glue.stop();
  home.cleanup();
});
beforeEach(() => {
  glue.calls.length = 0;
});

describe('a thread you are not in', () => {
  it('thread exits 1 with code not_a_recipient, a plain message and a next step', async () => {
    const result = await run(['thread', 'thr_preview'], opts());
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    const error = JSON.parse(result.stderr);
    expect(error).toMatchObject({ error: true, code: 'not_a_recipient' });
    expect(error.message).toContain('not a recipient of thread thr_preview');
    expect(error.hint).toContain('add you');
    expect(result.stderr).not.toContain('edges');
  });

  it('thread --pretty says the same in words', async () => {
    const result = await run(['thread', 'thr_preview', '--pretty'], opts());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: You are not a recipient of thread thr_preview');
    expect(result.stderr).toContain('add you');
  });

  it('download thr_… stops with the same code and writes no file', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'glue-preview-'));
    try {
      const result = await run(['download', 'thr_preview', '--out', out], opts());
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: true, code: 'not_a_recipient' });
      expect(readdirSync(out)).toEqual([]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('isThreadPreview matches a ThreadPreview and nothing else', async () => {
    const { isThreadPreview } = await import('../src/client-graphql.js');
    expect(isThreadPreview({ __typename: 'ThreadPreview' })).toBe(true);
    for (const node of [null, undefined, {}, { __typename: 'Thread' }, { __typename: 'User' }]) {
      expect(isThreadPreview(node)).toBe(false);
    }
  });
});

describe('what stays the same', () => {
  it('a thread that does not exist keeps its message and hint, with no code', async () => {
    const result = await run(['thread', 'thr_missing'], opts());
    expect(result.code).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error.message).toBe('Thread not found, or you cannot see it: thr_missing');
    expect(error.hint).toContain('glue threads');
    expect(error).not.toHaveProperty('code');
  });

  it('a thread you are in prints the same result', async () => {
    const result = await run(['thread', 'thr_mine'], opts());
    expect(result.code).toBe(0);
    const thread = JSON.parse(result.stdout);
    expect(Object.keys(thread)).toEqual([
      'id', 'subject', 'createdAt', 'threadType', 'parentThread', 'replyToMessage',
      'visibility', 'publicTo', 'recipients', 'messages',
    ]);
    expect(thread.messages.map((m: any) => m.id)).toEqual(['msg_1']);
  });

  it('send --thread to a thread you are not in still goes to Glue, which decides', async () => {
    const result = await run(['send', 'hello', '--thread', 'thr_preview', '--new', '--yes'], opts());
    expect(result.code).toBe(0);
    expect(glue.callsTo('SendMessage')).toHaveLength(1);
    expect(glue.callsTo('SendMessage')[0].variables.input.threadID).toBe('thr_preview');
  });

  it('thread-remove on a thread you are not in still goes to Glue, which decides', async () => {
    const result = await run(['thread-remove', 'thr_preview', 'usr_x'], opts());
    expect(result.code).toBe(0);
    expect(glue.callsTo('RemoveThreadRecipients')).toHaveLength(1);
  });
});

describe('what programs rely on', () => {
  it('a validator reading `--read-only --json thread <id> --limit 1` gets the code before the message', async () => {
    const result = await run(['--read-only', '--json', 'thread', 'thr_preview', '--limit', '1'], opts());
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    const error = JSON.parse(result.stderr);
    expect(Object.keys(error)).toEqual(['error', 'code', 'message', 'hint']);
    expect(error.code).toBe('not_a_recipient');
  });

  it('the library exports the check and the error, and getThread still returns the preview', async () => {
    const lib = await import(pathToFileURL(path.resolve(import.meta.dirname, '../dist/lib.js')).href);
    expect(lib.isThreadPreview({ __typename: 'ThreadPreview' })).toBe(true);
    const saved = process.env.GLUE_API_URL;
    process.env.GLUE_API_URL = glue.url;
    try {
      const client = new lib.GlueAPIClient({ accessToken: 'test-access-token' });
      expect(await client.getThread('thr_preview', 1)).toEqual({ __typename: 'ThreadPreview' });
      const error = await client.getAllThreadMessages('thr_preview').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(lib.NotARecipientError);
      expect(error).toMatchObject({ code: 'not_a_recipient', threadId: 'thr_preview' });
    } finally {
      if (saved === undefined) delete process.env.GLUE_API_URL;
      else process.env.GLUE_API_URL = saved;
    }
  });
});
