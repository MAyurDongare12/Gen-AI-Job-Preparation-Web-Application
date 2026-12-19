const express = require('express');
const { rateLimit } = require('express-rate-limit');
const authController = require('../controllers/auth.controller');
const authMiddleware = require('../middlewares/auth.middleware');
const authRouter = express.Router();

/**
 * Dedicated registration limiter guarding against bot creation attacks
 * 10 accounts created per IP address per hour
 */
const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: "Too many accounts created from this IP. Please try again in an hour." }
});

/**
 * @route POST /api/auth/register
 * @description Register a new user
 * @access Public
 */
authRouter.post('/register', registerLimiter, authController.registerUserController);

/**
 * @route POST /api/auth/login
 * @description Login a user with email and password, returns a JWT token in cookie
 * @access Public
 */
authRouter.post('/login', authController.loginUserController);

/**
 * @route POST /api/auth/logout
 * @description Logout a user by blacklisting the token, expects token in cookie or Bearer header
 * @access Public
 */
authRouter.post('/logout', authController.logoutUserController);

/**
 * @route GET /api/auth/get-me
 * @description Get the details of the logged in user, expects token in cookie
 * @access Private
 */
authRouter.get('/get-me', authMiddleware.authUser, authController.getMeController);

module.exports = authRouter;
