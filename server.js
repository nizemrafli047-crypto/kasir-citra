import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const INDEX_PATH = path.join(__dirname, 'index.html');

// Return 404 JSON for unimplemented /api/* routes so client probes fail cleanly
app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: 'Not found' });
});

// Serve index.html at root and SPA routes without exposing server/config files
app.get('/', (req, res) => {
  res.sendFile(INDEX_PATH);
});

app.use((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(404).end();
  }
  if (path.extname(req.path)) {
    return res.status(404).end();
  }
  res.sendFile(INDEX_PATH);
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CITRA ABADI — Racing POS running at http://0.0.0.0:${PORT}`);
});
