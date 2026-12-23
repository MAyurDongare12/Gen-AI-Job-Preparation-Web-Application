const mongoose = require('mongoose');

function stripSensitiveUserFields(_doc, ret) {
    if (ret && typeof ret === 'object') {
        delete ret.password;
    }
    return ret;
}

const userSchema = new mongoose.Schema({
    username: {
        type: String,
        unique: [true, "Username already taken"],
        required: [true, "Username is required"],
        trim: true
    },
    email: {
        type: String,
        unique: [true, "Account already exists with this email address"],
        required: [true, "Email is required"],
        trim: true,
        lowercase: true
    },
    fullName: {
        type: String,
        trim: true,
        maxlength: [120, "Full name must not exceed 120 characters"]
    },
    password: {
        type: String,
        required: [true, "Password is required"],
        minlength: [6, "Password must be at least 6 characters"],
        select: false
    }
}, {
    timestamps: true,
    toJSON: { transform: stripSensitiveUserFields },
    toObject: { transform: stripSensitiveUserFields }
});

const userModel = mongoose.model('user', userSchema);

module.exports = userModel;

