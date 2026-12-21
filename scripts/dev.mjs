import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import electronPath from 'electron';

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

async function main() {
  // Build Electron main & preload scripts first
  await runCommand('npx', ['tsc', '-p', 'tsconfig.electron.json']);

  // Start Vite dev server for renderer
  const server = await createServer();
  await server.listen();
  const address = server.httpServer.address();
  const port = typeof address === 'object' && address ? address.port : 5173;
  const devUrl = `http://127.0.0.1:${port}`;

  console.log(`Renderer dev server listening at ${devUrl}`);

  const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  delete env.ELECTRON_RUN_AS_NODE;

  const electronProc = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env,
  });

  const cleanup = async () => {
    if (!electronProc.killed) {
      electronProc.kill();
    }
    await server.close();
  };

  electronProc.on('close', async (code) => {
    await server.close();
    process.exit(code ?? 0);
  });

  process.on('SIGINT', async () => {
    await cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
