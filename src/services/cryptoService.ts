// ─── Crypto Service ─────────────────────────────────────────
//
// AES-GCM-256 encryption for sensitive localStorage values.
// CryptoKey is non-extractable, stored in IndexedDB ("oneneurone-keyring").
//
// Threat model: protects against casual inspection (DevTools, basic XSS).
// NOT a defense against an attacker with full browser access (they could
// use the CryptoKey from IDB directly).
//
// Format: "$SEALED$" + base64(12-byte IV + ciphertext)

const DB_NAME = 'oneneurone-keyring';
const STORE_NAME = 'keys';
const KEY_ID = 'seal-key';
const SEALED_PREFIX = '$SEALED$';

let cachedKey: CryptoKey | null = null;

// ─── IDB helpers ────────────────────────────────────────────

function openKeyringDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<CryptoKey | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db: IDBDatabase, key: string, value: CryptoKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function idbDelete(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ─── Public API ─────────────────────────────────────────────

/**
 * Initialize the seal key. Call ONCE at startup, before any seal/unseal.
 * Loads existing key from IDB or generates a new one.
 */
export async function initSealKey(): Promise<void> {
  if (cachedKey) return;

  try {
    const db = await openKeyringDb();
    const existing = await idbGet(db, KEY_ID);

    if (existing) {
      cachedKey = existing;
    } else {
      const newKey = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable
        ['encrypt', 'decrypt'],
      );
      await idbPut(db, KEY_ID, newKey);
      cachedKey = newKey;
    }

    db.close();
  } catch (err) {
    console.error('[OneNeurone] Failed to init seal key:', err);
    // Crypto unavailable — seal/unseal will pass through plaintext
  }
}

/**
 * Encrypt a plaintext string.
 * Returns "$SEALED$" + base64(iv + ciphertext).
 * Falls back to plaintext if key is unavailable.
 */
export async function seal(plaintext: string): Promise<string> {
  if (!cachedKey) return plaintext;

  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      cachedKey,
      encoded,
    );

    // Concatenate IV + ciphertext
    const combined = new Uint8Array(iv.length + ciphertext.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(ciphertext), iv.length);

    // Encode to base64
    let binary = '';
    for (let i = 0; i < combined.length; i++) {
      binary += String.fromCharCode(combined[i]);
    }
    return SEALED_PREFIX + btoa(binary);
  } catch (err) {
    console.error('[OneNeurone] Seal failed:', err);
    return plaintext;
  }
}

/**
 * Decrypt a "$SEALED$..." string.
 * If the value doesn't start with the prefix, returns it as-is (legacy plaintext).
 * Falls back to returning the raw value if decryption fails.
 */
export async function unseal(value: string): Promise<string> {
  if (!value.startsWith(SEALED_PREFIX)) return value;
  if (!cachedKey) return value;

  try {
    const base64 = value.slice(SEALED_PREFIX.length);
    const binary = atob(base64);
    const combined = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      combined[i] = binary.charCodeAt(i);
    }

    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      cachedKey,
      ciphertext,
    );

    return new TextDecoder().decode(decrypted);
  } catch (err) {
    console.error('[OneNeurone] Unseal failed:', err);
    return value;
  }
}

/** Returns true if the value is already sealed. */
export function isSealed(value: string): boolean {
  return value.startsWith(SEALED_PREFIX);
}

/** Returns true if AES-GCM encryption is available (CryptoKey loaded). */
export function isCryptoAvailable(): boolean {
  return cachedKey !== null;
}

/**
 * Delete the CryptoKey from IDB.
 * Called by purgeAllData to clean up all OneNeurone data.
 */
export async function destroySealKey(): Promise<void> {
  cachedKey = null;
  try {
    const db = await openKeyringDb();
    await idbDelete(db, KEY_ID);
    db.close();
  } catch {
    // Best effort — IDB may already be gone
  }
}
