import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDashboardServer } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const port = Number.parseInt(process.env.PORT ?? '3001', 10) || 3001;
const host = process.env.HOST ?? '0.0.0.0';
const dataFilePath =
  process.env.DATA_FILE ?? path.resolve(__dirname, '../data/store.json');
const initialFugleApiKey = process.env.FUGLE_API_KEY ?? '';

const runtime = createDashboardServer({
  dataFilePath,
  initialFugleApiKey,
  pulseSnapshotPath: process.env.PULSE_SNAPSHOT_PATH,
  pulseAutoSync: process.env.PULSE_AUTO_SYNC === 'true',
});

const shutdown = async (signal: string) => {
  console.log(`[twse-daytrade-dashboard] 收到 ${signal}，正在優雅關閉伺服器...`);
  await runtime.stop();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

runtime
  .start(port, host)
  .then(({ port: boundPort }) => {
    console.log(
      `[twse-daytrade-dashboard] 伺服器已啟動於 http://localhost:${boundPort} (mode=${runtime.getActiveProvider().mode})`,
    );
  })
  .catch((err) => {
    console.error('[twse-daytrade-dashboard] 伺服器啟動失敗:', err);
    process.exit(1);
  });
