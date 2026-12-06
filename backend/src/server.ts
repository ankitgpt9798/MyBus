import { createApp } from './app';
import { connectDb, disconnectDb } from './config/db';
import { productionWarnings } from './config/checks';
import { env } from './config/env';
import { startJobs, stopJobs } from './jobs';
import { registerNotificationListeners } from './services/notification.listeners';
import { mailTransport } from './services/mail.service';

async function main() {
  await connectDb();
  registerNotificationListeners();
  const server = createApp().listen(env.port, () => {
    console.log(`[api] MyBus API listening on http://localhost:${env.port}/api`);
    const transport = mailTransport();
    const consoleNote = env.nodeEnv === 'production' ? ' (emails are not sent; set BREVO_API_KEY or SMTP_HOST)' : ' (emails and verification links are printed here)';
    console.log(`[mail] transport: ${transport}${transport === 'console' ? consoleNote : ''}`);
    for (const warning of productionWarnings()) console.warn(`[config] warning: ${warning}`);
    console.log(env.photos.storage === 'cloudinary' ? `[photos] community photos are stored on Cloudinary (folder ${env.photos.cloudinary.folder})` : '[photos] community photos are stored in the uploads folder');
  });
  startJobs();

  const shutdown = async () => {
    stopJobs();
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] failed to start', err);
  process.exit(1);
});
