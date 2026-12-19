/**
 * @file jwtSecret.js
 * @description Dedicated startup validator and accessor for JWT_SECRET
 */

/**
 * Validates JWT_SECRET configuration on server boot.
 * Differentiates production (fail-fast, >= 32 chars) from development (dev fallback with warning).
 * Never prints the secret value or substrings to logs.
 */
function validateJwtSecret() {
    const isProduction = process.env.NODE_ENV === 'production';
    const secret = process.env.JWT_SECRET;

    if (isProduction) {
        if (!secret) {
            console.error('❌ FATAL: JWT_SECRET environment variable is missing in production.');
            process.exit(1);
            return;
        }
        if (secret.length < 32) {
            console.error(`❌ FATAL: JWT_SECRET length (${secret.length} chars) is insufficient. Production requires at least 32 characters.`);
            process.exit(1);
            return;
        }
    } else {
        if (!secret) {
            console.warn('⚠️ WARNING: JWT_SECRET is not set in development. Using development fallback secret.');
            process.env.JWT_SECRET = 'careerai_dev_jwt_secret_min_32_characters_key!';
        } else if (secret.length < 16) {
            console.warn(`⚠️ WARNING: JWT_SECRET length (${secret.length} chars) is short for development. Minimum 16 characters recommended.`);
        }
    }
}

/**
 * Returns the validated JWT secret string
 * @returns {string} Secret key
 */
function getJwtSecret() {
    return process.env.JWT_SECRET;
}

module.exports = {
    validateJwtSecret,
    getJwtSecret
};
