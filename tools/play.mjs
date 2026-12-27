// Local-only multiplayer. Use the same origin for game, cookie and WebSocket.
Object.assign(process.env, {BIND_HOST:'127.0.0.1',PORT:'5177',PUBLIC_ORIGIN:'http://127.0.0.1:5177',
  ALLOWED_ORIGINS:'',DB_PATH:'.local/havoc.db',HB_BACKUP_DIR:'',DATA_DIR:'.local',STATIC_DIR:'dist'});
await import('../server/main.ts');
