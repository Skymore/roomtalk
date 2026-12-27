import express, { Express } from 'express';
import path from 'node:path';

export function registerClientAssets(app: Express, clientDistPath: string) {
  // Vite fingerprints everything under dist/assets. A missing chunk from an
  // older release must not fall through to the SPA and cache HTML as a module.
  app.use('/assets', express.static(path.join(clientDistPath, 'assets'), {
    index: false,
    redirect: false,
    immutable: true,
    maxAge: '1y',
  }), (_req, res) => {
    res.set('Cache-Control', 'no-store').status(404).end();
  });
  app.use(express.static(clientDistPath));
}
