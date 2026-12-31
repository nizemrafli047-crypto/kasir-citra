import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getRoomBackup,
  getRoomStats,
  pullPosRecords,
  sanitizeRoom,
  upsertPosRecords,
  type IncomingSyncRow,
} from './src/db/pos.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env['PORT']) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_PATH = path.join(__dirname, 'index.html');

app.use(express.json({ limit: '15mb' }));

// Public health probe (no database connection on startup/health)
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    name: 'CITRA ABADI Cloud POS',
    version: '2.0',
    cloud: true,
    https: req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https',
    port: PORT,
    lanUrls: [],
  });
});

// Delta pull using monotonic server_seq cursor
app.get('/api/records', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? '';
    const room = sanitizeRoom(req.query['room']);
    const sinceSeq = Number(req.query['since'] ?? 0);
    const limit = Number(req.query['limit'] ?? 500);

    const data = await pullPosRecords({
      uid,
      email,
      room,
      sinceSeq,
      limit,
    });

    res.json(data);
  } catch (error) {
    console.error('GET /api/records failed:', error);
    res.status(500).json({ error: 'Gagal mengambil data dari server.' });
  }
});

// Conflict-free atomic upsert (LWW with deterministic device tie-breaking)
app.post('/api/records', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? '';
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      room?: string;
      deviceId?: string;
      deviceName?: string;
      rows?: IncomingSyncRow[];
    };

    if (!Array.isArray(body.rows)) {
      res.status(400).json({ error: 'Format data tidak valid.' });
      return;
    }

    const result = await upsertPosRecords({
      uid,
      email,
      room: sanitizeRoom(body.room),
      deviceId: typeof body.deviceId === 'string' ? body.deviceId : 'unknown',
      deviceName: typeof body.deviceName === 'string' ? body.deviceName : '',
      rows: body.rows,
    });

    res.json(result);
  } catch (error) {
    console.error('POST /api/records failed:', error);
    const msg = error instanceof Error && error.message === 'Invalid batch size.'
      ? 'Ukuran batch sinkronisasi melebihi batas.'
      : 'Gagal menyimpan data ke server.';
    res.status(error instanceof Error && error.message === 'Invalid batch size.' ? 400 : 500).json({ error: msg });
  }
});

// Room statistics and connected devices
app.get('/api/sync/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? '';
    const room = sanitizeRoom(req.query['room']);
    const stats = await getRoomStats({ uid, email, room });
    res.json(stats);
  } catch (error) {
    console.error('GET /api/sync/status failed:', error);
    res.status(500).json({ error: 'Gagal memuat status sinkronisasi.' });
  }
});

// Full authenticated room backup
app.get('/api/backup', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? '';
    const room = sanitizeRoom(req.query['room']);
    const backup = await getRoomBackup({ uid, email, room });
    res.setHeader('Content-Disposition', `attachment; filename="citra-pos-cloud-${room}.json"`);
    res.json(backup);
  } catch (error) {
    console.error('GET /api/backup failed:', error);
    res.status(500).json({ error: 'Gagal membuat backup cloud.' });
  }
});

// Reject unknown /api/* cleanly
app.use('/api', (_req, res) => {
  res.status(404).json({ ok: false, error: 'Endpoint tidak ditemukan.' });
});

// Serve public static assets only (never expose src/, server.ts, package.json, or config files)
app.use(
  express.static(PUBLIC_DIR, {
    index: false,
    dotfiles: 'ignore',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(`${path.sep}sw.js`)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Service-Worker-Allowed', '/');
      }
    },
  }),
);

// Serve index.html for root and SPA routes
app.get('/', (_req, res) => {
  res.sendFile(INDEX_PATH);
});

app.use((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(404).end();
    return;
  }
  if (path.extname(req.path)) {
    res.status(404).end();
    return;
  }
  res.sendFile(INDEX_PATH);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CITRA ABADI Cloud POS running at http://0.0.0.0:${PORT}`);
});
