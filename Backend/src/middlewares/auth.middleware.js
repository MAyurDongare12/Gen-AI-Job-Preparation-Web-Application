const jwt = require('jsonwebtoken');
const tokenBlacklistModel = require('../models/blacklist.model');
const { getJwtSecret } = require('../config/jwtSecret');

async function authUser(req, res, next) {
    try {
        const cookieToken = typeof req.cookies?.token === 'string' ? req.cookies.token.trim() : '';
        let token = cookieToken;

        if (!token && req.headers?.authorization !== undefined) {
            const authHeader = typeof req.headers.authorization === 'string'
                ? req.headers.authorization
                : '';

            if (!authHeader.startsWith('Bearer ')) {
                return res.status(401).json({
                    message: "Invalid or expired token. Please log in again."
                });
            }

            const bearerToken = authHeader.slice(7).trim();
            if (!bearerToken || /\s/.test(bearerToken)) {
                return res.status(401).json({
                    message: "Invalid or expired token. Please log in again."
                });
            }

            token = bearerToken;
        }

        if (!token) {
            return res.status(401).json({
                message: "Authentication required. Please log in."
            });
        }

        const decoded = jwt.verify(token, getJwtSecret(), {
            algorithms: ['HS256']
        });

        const isTokenBlacklisted = await tokenBlacklistModel.findOne({ token });
        if (isTokenBlacklisted) {
            return res.status(401).json({
                message: "Session expired or invalid. Please log in again."
            });
        }

        req.user = decoded;
        req.token = token;
        next();
    } catch (err) {
        console.error('Auth middleware error:', err && err.message);
        return res.status(401).json({
            message: "Invalid or expired token. Please log in again."
        });
    }
}

module.exports = { authUser };
