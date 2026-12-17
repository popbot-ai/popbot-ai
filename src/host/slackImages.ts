import { randomUUID } from 'node:crypto';
import type { HostAttachment } from '@shared/hostProtocol';

export interface SlackFile {
  mimetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
  is_external?: boolean;
}

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES = 4;

function imageExtension(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}

async function download(file: SlackFile, token: () => string): Promise<HostAttachment | undefined> {
  if (file.is_external || (file.size ?? 0) > MAX_BYTES) return;
  const url = new URL(file.url_private ?? file.url_private_download ?? '');
  // Only send the bot token to Slack's file host, never to a redirect or a link in user text.
  if (url.origin !== 'https://files.slack.com' || url.username || url.password) return;
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token() },
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  const ext = imageExtension(bytes);
  if (ext) return { name: `slack-${randomUUID()}.${ext}`, isImage: true, dataBase64: bytes.toString('base64') };
}

export async function slackImages(files: SlackFile[], token: () => string): Promise<HostAttachment[]> {
  const images = files.filter(file => file.mimetype?.startsWith('image/')).slice(0, MAX_IMAGES);
  const results = await Promise.all(images.map(file => download(file, token).catch(() => undefined)));
  return results.filter((image): image is HostAttachment => !!image);
}
