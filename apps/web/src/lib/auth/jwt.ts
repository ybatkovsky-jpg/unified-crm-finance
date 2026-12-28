import { SignJWT, importSPKI, jwtVerify } from 'jose';

const TRUSTED_PUBLIC_KEY = process.env.AUTH_TRUSTED_PUBLIC_KEY;
if (!TRUSTED_PUBLIC_KEY && !process.env.AUTH_SECRET) {
  throw new Error('FATAL: AUTH_SECRET environment variable is required');
}
const SECRET = TRUSTED_PUBLIC_KEY ? null : new TextEncoder().encode(process.env.AUTH_SECRET);
let trustedVerificationKey: Promise<CryptoKey> | undefined;
const ISSUER = process.env.AUTH_ISSUER || 'pro-mebel-erp';
const AUDIENCE = process.env.AUTH_AUDIENCE || 'pro-mebel-erp-users';

export interface SessionPayload {
  sub: string; // user id
  sid?:string; // database-backed session identifier
  email: string;
  name: string;
  roleCodes: string[]; // может быть несколько ролей
}

export async function signSession(p: SessionPayload): Promise<string> {
  if (!SECRET) throw new Error('SESSION_SIGNING_REQUIRES_TRUSTED_ISSUER');
  return new SignJWT({ email: p.email, name: p.name, roleCodes: p.roleCodes })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(p.sub)
    .setJti(p.sid??crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('7d')
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .sign(SECRET);
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  try {
    const key = TRUSTED_PUBLIC_KEY
      ? await (trustedVerificationKey ??= importSPKI(TRUSTED_PUBLIC_KEY, 'ES256'))
      : SECRET!;
    const { payload } = await jwtVerify(token, key, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: [TRUSTED_PUBLIC_KEY ? 'ES256' : 'HS256'],
      requiredClaims:['sub','jti','iat','exp'],
    });
    const roleCodes = Array.isArray(payload.roleCodes)
      ? (payload.roleCodes as string[])
      : typeof payload.roleCodes === 'string'
        ? [payload.roleCodes]
        : [];
    return {
      sub: payload.sub as string,
      sid:payload.jti as string,
      email: payload.email as string,
      name: payload.name as string,
      roleCodes,
    };
  } catch {
    return null;
  }
}
