// Génère les clés anon / service_role (JWT HS256) pour le stack local
import crypto from 'node:crypto';
const secret = process.env.JWT_SECRET || 'super-secret-jwt-token-with-at-least-32-characters-long';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (payload) => {
  const data = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`;
  return `${data}.${crypto.createHmac('sha256', secret).update(data).digest('base64url')}`;
};
const exp = 2000000000;
console.log(`ANON_KEY=${sign({ iss: 'supabase-demo', role: 'anon', exp })}`);
console.log(`SERVICE_ROLE_KEY=${sign({ iss: 'supabase-demo', role: 'service_role', exp })}`);
