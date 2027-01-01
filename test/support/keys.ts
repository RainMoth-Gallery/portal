// A throwaway RSA key pair, in the format GitHub hands out.
// @ts-ignore: Node built-ins for tests only; the project is typed for Workers.
import { generateKeyPairSync } from 'node:crypto';

export const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
