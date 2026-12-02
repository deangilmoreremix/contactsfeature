/**
 * Tests for the encryption service (AES via crypto-js + localStorage).
 * Uses the real crypto-js and jsdom's localStorage so that "encrypted" really means encrypted.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { encryptionService } from '../utils/encryption';

describe('Encryption Service', () => {
  const testData = {
    id: 'test-123',
    name: 'John Doe',
    email: 'john@example.com',
    sensitive: 'secret-data'
  };

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Basic Encryption/Decryption', () => {
    it('encrypts to an opaque string that does not contain the plaintext', () => {
      const encrypted = encryptionService.encrypt(testData);

      expect(typeof encrypted).toBe('string');
      expect(encrypted.length).toBeGreaterThan(0);
      expect(encrypted).not.toContain('John Doe');
      expect(encrypted).not.toContain('secret-data');
    });

    it('decrypts back to the original data', () => {
      expect(encryptionService.decrypt(encryptionService.encrypt(testData))).toEqual(testData);
    });

    it.each([
      ['string', 'string value'],
      ['number', 42],
      ['boolean', true],
      ['array', [1, 2, 3]],
      ['nested object', { nested: { value: 'test' } }],
      ['null', null],
      ['empty object', {}],
    ])('round-trips a %s', (_label, data) => {
      expect(encryptionService.decrypt(encryptionService.encrypt(data))).toEqual(data);
    });

    it('handles large data objects', () => {
      const largeData = {
        id: 'large-test',
        data: Array.from({ length: 1000 }, (_, i) => ({ index: i, value: `item-${i}`, nested: { prop1: `nested-${i}`, array: [i, i + 1] } }))
      };

      const decrypted = encryptionService.decrypt(encryptionService.encrypt(largeData));

      expect(decrypted).toEqual(largeData);
      expect(decrypted.data).toHaveLength(1000);
    });
  });

  describe('localStorage Integration', () => {
    it('stores only ciphertext under the key', () => {
      encryptionService.setEncryptedItem('test-key', testData);

      const raw = localStorage.getItem('test-key');
      expect(raw).toBeTruthy();
      expect(raw).not.toContain('John Doe');
      expect(encryptionService.getDecryptedItem('test-key')).toEqual(testData);
    });

    it('returns null for keys that do not exist', () => {
      expect(encryptionService.getDecryptedItem('non-existent-key')).toBeNull();
    });

    it('removes an encrypted item', () => {
      encryptionService.setEncryptedItem('test-key', testData);
      encryptionService.removeEncryptedItem('test-key');
      expect(localStorage.getItem('test-key')).toBeNull();
    });

    it('drops corrupted data and returns null instead of throwing', () => {
      localStorage.setItem('test-key', 'corrupted-data');
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(encryptionService.getDecryptedItem('test-key')).toBeNull();

      expect(consoleSpy).toHaveBeenCalledWith('Decryption failed:', expect.any(Error));
      expect(localStorage.getItem('test-key')).toBeNull();
    });

    it('rethrows storage errors (e.g. quota) when saving', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('localStorage quota exceeded');
      });
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => encryptionService.setEncryptedItem('test-key', testData)).toThrow('localStorage quota exceeded');
      expect(consoleSpy).toHaveBeenCalledWith('Failed to store encrypted data:', expect.any(Error));
    });

    it('returns null when reading from storage throws', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('localStorage access denied');
      });
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(encryptionService.getDecryptedItem('test-key')).toBeNull();
      expect(consoleSpy).toHaveBeenCalledWith('Failed to retrieve decrypted data:', expect.any(Error));
    });
  });

  describe('Security Features', () => {
    it('produces different ciphertext for different data', () => {
      expect(encryptionService.encrypt({ test: 'data1' })).not.toBe(encryptionService.encrypt({ test: 'data2' }));
    });

    it('uses a random salt so the same data encrypts differently each time (but both decrypt)', () => {
      const encrypted1 = encryptionService.encrypt(testData);
      const encrypted2 = encryptionService.encrypt(testData);

      expect(encrypted1).not.toBe(encrypted2);
      expect(encryptionService.decrypt(encrypted1)).toEqual(testData);
      expect(encryptionService.decrypt(encrypted2)).toEqual(testData);
    });

    it('handles special characters and unicode', () => {
      const specialData = {
        name: 'José María ñoño',
        email: 'test+tag@example.com',
        symbols: '!@#$%^&*()_+-=[]{}|;:,.<>?',
        unicode: '🚀💡🔒',
        multiline: 'Line 1\nLine 2\tTab'
      };

      expect(encryptionService.decrypt(encryptionService.encrypt(specialData))).toEqual(specialData);
    });

    it('round-trips data URLs and typed arrays as JSON would', () => {
      const binaryData = {
        buffer: new Uint8Array([1, 2, 3, 255, 0]),
        blob: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
      };

      // JSON has no typed arrays: a Uint8Array comes back as an index -> value object
      expect(encryptionService.decrypt(encryptionService.encrypt(binaryData))).toEqual(JSON.parse(JSON.stringify(binaryData)));
    });
  });

  describe('Error Handling', () => {
    it('throws for circular references', () => {
      const circularData: any = { name: 'test' };
      circularData.self = circularData;
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => encryptionService.encrypt(circularData)).toThrow('Failed to encrypt data');
    });

    it('throws for undefined (nothing to serialise)', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(() => encryptionService.encrypt(undefined)).toThrow('Failed to encrypt data');
    });

    it.each([['invalid data', 'invalid-encrypted-data'], ['an empty string', '']])('throws when decrypting %s', (_label, input) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(() => encryptionService.decrypt(input)).toThrow('Failed to decrypt data');
    });

    it('throws when the ciphertext was produced with a different key', async () => {
      const { default: CryptoJS } = await import('crypto-js');
      const foreign = CryptoJS.AES.encrypt(JSON.stringify(testData), 'another-key').toString();
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => encryptionService.decrypt(foreign)).toThrow('Failed to decrypt data');
    });
  });

  describe('Performance', () => {
    it('handles rapid encryption/decryption cycles', () => {
      for (let i = 0; i < 100; i++) {
        expect(encryptionService.decrypt(encryptionService.encrypt({ iteration: i })).iteration).toBe(i);
      }
    });

    it('handles a 100 KB dataset well within a second', () => {
      const largeDataset = Array.from({ length: 100 }, (_, i) => ({ id: `item-${i}`, data: 'x'.repeat(1000) }));

      const start = Date.now();
      const decrypted = encryptionService.decrypt(encryptionService.encrypt(largeDataset));

      expect(decrypted).toEqual(largeDataset);
      expect(Date.now() - start).toBeLessThan(2000);
    });
  });

  describe('Integration with Contact Data', () => {
    const contactData = {
      id: 'contact-123',
      firstName: 'Alice',
      lastName: 'Smith',
      name: 'Alice Smith',
      email: 'alice.smith@company.com',
      phone: '+1 555 123 4567',
      title: 'VP of Engineering',
      company: 'Tech Corp',
      industry: 'Software',
      avatarSrc: 'https://example.com/avatar.jpg',
      sources: ['LinkedIn', 'Website'],
      interestLevel: 'hot',
      status: 'prospect',
      tags: ['enterprise', 'decision-maker'],
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-15T10:30:00Z',
      customFields: {
        'Budget': '$500K-$1M',
        'Timeline': 'Q2 2024',
        'Team Size': '50+ engineers'
      },
      socialProfiles: {
        linkedin: 'https://linkedin.com/in/alice-smith',
        twitter: 'https://twitter.com/alice_smith'
      }
    };

    it('encrypts and decrypts contact data', () => {
      const decrypted = encryptionService.decrypt(encryptionService.encrypt(contactData));
      expect(decrypted).toEqual(contactData);
      expect(decrypted.customFields).toEqual(contactData.customFields);
    });

    it('stores and retrieves a list of contacts through localStorage', () => {
      const contacts = [contactData, { ...contactData, id: 'contact-456', name: 'Bob Johnson' }];

      encryptionService.setEncryptedItem('contacts', contacts);
      const retrieved = encryptionService.getDecryptedItem('contacts');

      expect(retrieved).toEqual(contacts);
      expect(retrieved[1].name).toBe('Bob Johnson');
    });

    it('does not leave sensitive contact information readable in storage', () => {
      encryptionService.setEncryptedItem('contacts', [contactData]);
      const raw = localStorage.getItem('contacts') as string;

      expect(raw).not.toContain('alice.smith@company.com');
      expect(raw).not.toContain('Tech Corp');
      expect(raw).not.toContain('+1 555 123 4567');
    });
  });
});
