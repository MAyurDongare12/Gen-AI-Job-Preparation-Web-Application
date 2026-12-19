const mongoose = require('mongoose');
const userModel = require('../models/user.model');
const tokenBlacklistModel = require('../models/blacklist.model');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../config/jwtSecret');
const { isDevelopmentEnv, sendControllerError } = require('../utils/errorResponse');

const MAX_LOGOUT_TOKEN_LENGTH = 4096;
const JWT_FORMAT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const isProduction = process.env.NODE_ENV === 'production';
const getCookieOptions = () => ({
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    maxAge: 24 * 60 * 60 * 1000, // 1 day
    path: '/'
});
const getClearCookieOptions = () => ({
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: '/'
});

/**
 * @name registerUserController
 * @description Register a new user, expects username, email and password in the request body
 * @access Public
 */
async function registerUserController(req, res) {
    try {
        let { username, email, password } = req.body;

        if (!username || !email || !password) {
            return res.status(400).json({
                message: "Please provide username, email and password"
            });
        }

        username = username.trim();
        email = email.toLowerCase().trim();

        if (username.length < 3) {
            return res.status(400).json({
                message: "Username must be at least 3 characters long"
            });
        }

        if (password.length < 6) {
            return res.status(400).json({
                message: "Password must be at least 6 characters long"
            });
        }

        // Pre-flight: database must be connected
        const mongoose = require('mongoose');
        if (mongoose.connection.readyState !== 1) {
            console.error('MongoDB not connected. readyState:', mongoose.connection.readyState);
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            });
        }

        const isUserAlreadyExists = await userModel.findOne({
            $or: [
                { username },
                { email }
            ]
        });

        if (isUserAlreadyExists) {
            return res.status(400).json({
                message: "An account with this username or email already exists"
            });
        }

        const hash = await bcrypt.hash(password, 10);

        const user = await userModel.create({
            username,
            email,
            password: hash
        });

        const jwtSecret = getJwtSecret();
        const token = jwt.sign({
            id: user._id.toString(),
            username: user.username
        },
            jwtSecret,
            {
                expiresIn: '1d',
                algorithm: 'HS256'
            }
        );

        res.cookie('token', token, getCookieOptions());

        // Browser credential isolation: never expose JWT in JSON responses
        res.status(201).json({
            message: "User registered successfully",
            user: {
                id: user._id,
                username: user.username,
                email: user.email
            }
        });
    } catch (error) {
        const isValidation = error && error.name === 'ValidationError';
        const status = isValidation ? 400 : 500;
        const publicMessage = isValidation
            ? (isDevelopmentEnv() ? error.message : "Invalid registration details provided.")
            : "Failed to register user";
        return sendControllerError(res, status, publicMessage, error, 'registerUserController');
    }
}

/**
 * @name loginUserController
 * @description Login a user, expects email and password in the request body
 * @access Public
 */
async function loginUserController(req, res) {
    try {
        let { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                message: "Please provide both email and password"
            });
        }

        email = email.toLowerCase().trim();

        // Pre-flight: database must be connected
        const mongoose = require('mongoose');
        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            });
        }

        const user = await userModel.findOne({ email });

        if (!user) {
            return res.status(400).json({
                message: "Invalid email or password"
            });
        }

        const isPasswordValid = await bcrypt.compare(password, user.password);
        if (!isPasswordValid) {
            return res.status(400).json({
                message: "Invalid email or password"
            });
        }

        const jwtSecret = getJwtSecret();
        const token = jwt.sign({
            id: user._id.toString(),
            username: user.username
        },
            jwtSecret,
            {
                expiresIn: '1d',
                algorithm: 'HS256'
            }
        );

        res.cookie('token', token, getCookieOptions());

        // Browser credential isolation: never expose JWT in JSON responses
        res.status(200).json({
            message: "User logged in successfully",
            user: {
                id: user._id,
                username: user.username,
                email: user.email
            }
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to login", error, 'loginUserController');
    }
}

/**
 * @name logoutUserController
 * @description Logout a user by persisting token revocation in MongoDB before clearing session cookie
 * @access Public
 */
async function logoutUserController(req, res) {
    try {
        let token = req.cookies?.token;
        if (!token && req.headers?.authorization) {
            const authHeader = req.headers.authorization;
            token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
        }

        if (!token) {
            res.clearCookie('token', getClearCookieOptions());
            return res.status(200).json({
                message: "User logged out successfully",
                revoked: false
            });
        }

        // Reject malformed, oversized, or non-server-signed tokens from polluting blacklist storage
        const jwtSecret = getJwtSecret();
        let isServerSignedJwt = false;
        if (
            typeof token === 'string' &&
            token.length <= MAX_LOGOUT_TOKEN_LENGTH &&
            JWT_FORMAT_RE.test(token) &&
            jwtSecret
        ) {
            try {
                jwt.verify(token, jwtSecret, {
                    algorithms: ['HS256'],
                    ignoreExpiration: true
                });
                isServerSignedJwt = true;
            } catch {
                isServerSignedJwt = false;
            }
        }

        if (!isServerSignedJwt) {
            res.clearCookie('token', getClearCookieOptions());
            return res.status(200).json({
                message: "User logged out successfully",
                revoked: false
            });
        }

        if (mongoose.connection.readyState !== 1) {
            console.error('MongoDB not connected during logout revocation. readyState:', mongoose.connection.readyState);
            return res.status(503).json({
                message: "Logout failed: token revocation store is temporarily unavailable. Please retry.",
                revoked: false
            });
        }

        try {
            const alreadyBlacklisted = await tokenBlacklistModel.findOne({ token });
            if (!alreadyBlacklisted) {
                try {
                    await tokenBlacklistModel.create({ token });
                } catch (createErr) {
                    if (createErr?.code === 11000) {
                        const confirmedExisting = await tokenBlacklistModel.findOne({ token });
                        if (!confirmedExisting) {
                            throw createErr;
                        }
                    } else {
                        throw createErr;
                    }
                }
            }
        } catch (blacklistErr) {
            console.error('Error persisting token blacklist during logout:', blacklistErr.message);
            return res.status(503).json({
                message: "Logout failed: unable to persist token revocation. Please retry.",
                revoked: false
            });
        }

        res.clearCookie('token', getClearCookieOptions());
        return res.status(200).json({
            message: "User logged out successfully",
            revoked: true
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to logout", error, 'logoutUserController', {
            extra: { revoked: false }
        });
    }
}

/**
 * @name getMeController
 * @description Get the details of the logged in user, expects token in cookie
 * @access Private
 */
async function getMeController(req, res) {
    try {
        const userId = req.user?.id || req.user?._id;
        if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) {
            return res.status(400).json({ message: "Invalid user identifier." });
        }

        const user = await userModel.findById(userId);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        res.status(200).json({
            message: "User details fetched successfully",
            user: {
                id: user._id,
                username: user.username,
                email: user.email
            }
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to fetch user details", error, 'getMeController');
    }
}

module.exports = { registerUserController, loginUserController, logoutUserController, getMeController };
