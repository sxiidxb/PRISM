import 'dotenv/config';
import path from 'node:path';

const dataDir = process.env.DATA_DIR?.trim() || './data';
const dashboardPort = Number(process.env.DASHBOARD_PORT ?? 3000);
const dashboardHost = process.env.DASHBOARD_HOST?.trim() || '127.0.0.1';

export const env = {
  token: process.env.DISCORD_TOKEN?.trim() || '',
  clientId: process.env.CLIENT_ID?.trim() || '',
  clientSecret: process.env.DISCORD_CLIENT_SECRET?.trim() || '',
  guildId: process.env.GUILD_ID?.trim() || '',
  ownerId: process.env.OWNER_DISCORD_ID?.trim() || '1052909930073567232',
  dataDir,
  dataFile: path.resolve(dataDir, 'prism.json'),
  // When set, all state lives in PostgreSQL instead of the JSON file. Empty
  // means the file backend stays in charge, which is the current deployment.
  databaseUrl: process.env.DATABASE_URL?.trim() || '',
  dashboardPort,
  dashboardHost,
  dashboardBaseUrl:
    process.env.DASHBOARD_BASE_URL?.trim().replace(/\/$/, '') || `http://${dashboardHost}:${dashboardPort}`,
};

export function assertEnv() {
  const missing = [];
  if (!env.token) missing.push('DISCORD_TOKEN');
  if (!env.clientId) missing.push('CLIENT_ID');
  if (missing.length) {
    console.error(
      `Missing required environment values: ${missing.join(', ')}.\n` +
        'Copy .env.example to .env and fill them in.',
    );
    process.exit(1);
  }
  if (!/^[\w-]{20,}$/.test(env.token)) {
    console.warn('DISCORD_TOKEN does not look like a bot token. Double-check .env.');
  }
}
