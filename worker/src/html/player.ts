import { tokenQuery } from '../auth';
import { loadCatalog } from '../catalog';
import type { CatalogEntry, Env } from '../types';
import { STYLES } from './styles';
import { VR_AMBIENT_JS } from './vr-ambient';
import { VR_TOGGLE_JS } from './vr-toggle';

/**
 * Per-video page. Loads the DeoVR `<deo-video>` web component (bundle
 * served from R2 under `assets/deovr/`) so 180°/MKX200/etc. content plays
 * as actual VR in the browser, just like the legacy nginx setup.
 *
 * Plus deep-link buttons to launch the headset's DeoVR / HereSphere apps,
 * and a metadata table.
 */
export async function renderPlayer(
  filename: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const { entries } = await loadCatalog(env, ctx);
  const entry = entries.find((e) => e.filename === filename);
  if (!entry) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const url = new URL(request.url);
  const tq = tokenQuery(env);
  const html = renderHtml(entry, url.origin, tq);

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
    },
  });
}

function renderHtml(entry: CatalogEntry, origin: string, tq: string): string {
  const fn = encodeURIComponent(entry.filename);
  const videoUrl = `/v/${fn}?${tq}`;
  const thumbUrl = `/t/${fn}?${tq}`;
  // DeoVR deeplink: opens the headset's DeoVR app and points it at our scene JSON.
  const sceneUrl = `${origin}/deovr/${fn}?${tq}`;
  const deovrDeeplink = `deovr://${sceneUrl.replace(/^https?:\/\//, '')}`;
  // HereSphere uses heresphere:// with the same convention.
  const hereDeeplink = `heresphere://${sceneUrl.replace(/^https?:\/\//, '')}`;

  const sizeGB = (entry.size / 1024 / 1024 / 1024).toFixed(2);
  const duration = entry.sidecar?.duration ? formatDuration(entry.sidecar.duration) : null;
  const dimensions =
    entry.sidecar?.width && entry.sidecar?.height
      ? `${entry.sidecar.width}×${entry.sidecar.height}`
      : null;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0b0d12">
<title>${escapeHtml(entry.vr.title)}</title>
<link rel="stylesheet" type="text/css" href="/assets/deovr/styles.css?${tq}">
<style>${STYLES}</style>
<style>
  /* Constrain the DeoVR canvas so it fits inside our chrome. */
  deo-video, deo-video iframe, deo-video canvas {
    width: 100% !important;
    aspect-ratio: 16 / 9;
    background: #000;
    border-radius: 12px;
    margin-bottom: 16px;
    display: block;
  }
</style>
<script>${VR_TOGGLE_JS}</script>
<script>${VR_AMBIENT_JS}</script>
<script src="/assets/deovr/bundle.js?${tq}" async></script>
</head>
<body>
<div class="player">
  <a class="player-back" href="/?${tq}">← Library</a>
  <h1 class="player-title">${escapeHtml(entry.vr.title)}</h1>

  <deo-video poster="${thumbUrl}"${flatScreenAttributes(entry)}>
    <source src="${videoUrl}" type="video/mp4">
  </deo-video>

  <p class="player-hint">In VR: click a thumbstick to switch between flat screen and 180°.</p>

  <div class="player-actions">
    <a class="btn" href="${deovrDeeplink}">Open in DeoVR</a>
    <a class="btn secondary" href="${hereDeeplink}">Open in HereSphere</a>
    <a class="btn secondary" href="${videoUrl}" download>Download</a>
  </div>

  <dl class="player-meta">
    ${entry.vr.studio ? metaRow('Studio', entry.vr.studio) : ''}
    ${entry.vr.resolutionLabel ? metaRow('Resolution', entry.vr.resolutionLabel) : ''}
    ${dimensions ? metaRow('Pixels', dimensions) : ''}
    ${duration ? metaRow('Length', duration) : ''}
    ${metaRow('Projection', projectionLabel(entry.vr.projection, entry.vr.fov))}
    ${metaRow('Stereo', entry.vr.stereoMode.toUpperCase())}
    ${metaRow('Size', `${sizeGB} GB`)}
  </dl>
</div>
</body>
</html>`;
}

/**
 * Flat 3D files (2D->3D conversions) must tell <deo-video> to draw a screen, or it maps the
 * frame onto a 180-degree dome. VR projections keep the component's defaults.
 */
function flatScreenAttributes(entry: CatalogEntry): string {
  if (entry.vr.projection !== 'flat') return '';
  const format = entry.vr.stereoMode === 'tb' ? 'TB' : entry.vr.stereoMode === 'off' ? 'mono' : 'LR';
  const attributes = [` flat format="${format}"`];
  const { width, height } = entry.sidecar ?? { width: null, height: null };
  if (width && height) {
    // Aspect of one eye's picture, e.g. 7680x2160 full SBS -> 3840:2160.
    const eyeWidth = format === 'LR' ? width / 2 : width;
    const eyeHeight = format === 'TB' ? height / 2 : height;
    attributes.push(` flat-aspect="${Math.round(eyeWidth)}:${Math.round(eyeHeight)}"`);
  }
  return attributes.join('');
}

function metaRow(label: string, value: string): string {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

function projectionLabel(projection: string, fov: number): string {
  switch (projection) {
    case 'mkx200':
      return 'MKX200';
    case 'mkx220':
      return 'MKX220';
    case 'rf52':
      return 'RF52';
    case 'fisheye':
      return 'Fisheye';
    case 'equirect-360':
      return '360° Equirect';
    case 'flat':
      return 'Flat';
    default:
      return `${fov}° Equirect`;
  }
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
