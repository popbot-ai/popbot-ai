import { afterEach, expect, it, vi } from 'vitest';
import { slackImages } from './slackImages';

const file = { mimetype: 'image/png', url_private: 'https://files.slack.com/files-pri/image.png' };
afterEach(() => { vi.unstubAllGlobals(); });

it('limits downloads and rejects non-image responses even with Slack image metadata', async () => {
  const request = vi.fn(async () => new Response('<html>Sign in</html>'));
  vi.stubGlobal('fetch', request);
  expect(await slackImages(Array(9).fill(file), () => 'fixture')).toEqual([]);
  expect(request).toHaveBeenCalledTimes(4);
});

it('stops reading an oversized image without trusting the advertised size', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel,
  });
  vi.stubGlobal('fetch', async () => new Response(stream));
  expect(await slackImages([{ ...file, size: 12 }], () => 'fixture')).toEqual([]);
  expect(cancel).toHaveBeenCalledOnce();
});

it('never requests a credential or makes a request for external files or lookalike domains', async () => {
  const request = vi.fn();
  const token = vi.fn();
  vi.stubGlobal('fetch', request);
  expect(await slackImages([
    { ...file, is_external: true },
    { ...file, url_private: 'https://files.slack.com.example.org/image.png' },
    { ...file, url_private: 'http://files.slack.com/image.png' },
  ], token)).toEqual([]);
  expect(token).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
