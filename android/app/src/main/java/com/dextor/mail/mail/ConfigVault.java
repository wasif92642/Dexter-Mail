package com.dextor.mail.mail;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Password encryption of the config file: PBKDF2-HMAC-SHA256 + AES-256-GCM (tag appended to the ciphertext).
 * Must stay compatible with desktop/vault.cjs. Plain Java so it can be tested off-device.
 */
final class ConfigVault {
    static final int ITERATIONS = 600_000;
    private static final int MAX_ITERATIONS = 5_000_000;

    private ConfigVault() {}

    static byte[] random(int n) {
        byte[] b = new byte[n];
        new SecureRandom().nextBytes(b);
        return b;
    }

    static byte[] seal(String passphrase, byte[] salt, byte[] iv, byte[] plain) throws GeneralSecurityException {
        return crypt(Cipher.ENCRYPT_MODE, passphrase, ITERATIONS, salt, iv, plain);
    }

    static byte[] open(String passphrase, int iterations, byte[] salt, byte[] iv, byte[] sealed) throws GeneralSecurityException {
        if (iterations < 1 || iterations > MAX_ITERATIONS) throw new GeneralSecurityException("Unsupported config file");
        return crypt(Cipher.DECRYPT_MODE, passphrase, iterations, salt, iv, sealed);
    }

    private static byte[] crypt(int mode, String passphrase, int iterations, byte[] salt, byte[] iv, byte[] in) throws GeneralSecurityException {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(mode, new SecretKeySpec(pbkdf2(passphrase, salt, iterations), "AES"), new GCMParameterSpec(128, iv));
        return c.doFinal(in);
    }

    /** One 32-byte block of PBKDF2. Android 6/7 has no built-in PBKDF2WithHmacSHA256. */
    private static byte[] pbkdf2(String passphrase, byte[] salt, int iterations) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(passphrase.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update(salt);
        byte[] u = mac.doFinal(new byte[]{0, 0, 0, 1});
        byte[] out = u.clone();
        for (int i = 1; i < iterations; i++) {
            u = mac.doFinal(u);
            for (int j = 0; j < out.length; j++) out[j] ^= u[j];
        }
        return out;
    }
}
