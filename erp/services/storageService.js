const fs = require('fs');
const path = require('path');
const os = require('os');

const IS_SERVERLESS = !!(process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);

function getUploadBaseDir() {
  return IS_SERVERLESS
    ? path.join(os.tmpdir(), 'uploads')
    : path.join(__dirname, '..', 'public', 'uploads');
}

function getStorageProvider() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return 'vercel_blob';
  if (process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID) return 's3';
  return IS_SERVERLESS ? 'ephemeral_tmp' : 'local_disk';
}

function resolveUploadedFilePath(subDir, filename) {
  const candidates = [
    path.join(__dirname, '..', 'public', 'uploads', subDir, filename),
    path.join(__dirname, '..', 'uploads', subDir, filename),
    path.join(os.tmpdir(), 'uploads', subDir, filename)
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

function getStorageDiagnostics() {
  const provider = getStorageProvider();
  return {
    provider,
    isServerless: IS_SERVERLESS,
    persistent: provider !== 'ephemeral_tmp',
    uploadBaseDir: getUploadBaseDir(),
    externalStorageConfigured: provider === 'vercel_blob' || provider === 's3'
  };
}

module.exports = {
  IS_SERVERLESS,
  getUploadBaseDir,
  getStorageProvider,
  resolveUploadedFilePath,
  getStorageDiagnostics
};
