const mongoose = require("mongoose");

/**
 * - job description schema : String
 * - resume text : String
 * - Self description : String
 * 
 * - matchScore : Number
 * 
 * - Technical questions :
 *        [{
 *           question : " ",
 *           intention : " ",
 *           answer : " ",
 *        }]
 * - Behavioral questions :
 *       [{ 
 *          question : " ",
 *         intention : " ",
 *         answer : " ",
 *       }]
 * - Skill gaps : [{
 *         skill : " ",
 *         severity : {
 *           type : String,
 *          enum : ["low", "medium", "high"]
 *        },
 * }]
 * 
 * - preparation plan : [{
 *       day : Number,
 *       focus : String,
 *       tasks : [String]
 * }]
 */

const preparationPlanSchema = new mongoose.Schema ({
    day : {
        type : Number,
        required : [true, "Day is required"],
    },
    focus : {
        type : String,
        required : [true, "Focus is required"],
    },
    tasks : [{
        type : String,
        required : [true, "Task is required"],
    }]
}, { _id : false
})

const skillGapSchema = new mongoose.Schema ({
    skill : {
        type : String,
        required : [true, "Skill is required"],
    },
    severity : {
        type : String,
        enum : ["low", "medium", "high"],
        required : [true, "Severity is required"],
    }
}, { _id : false
})


const behavioralQuestionSchema = new mongoose.Schema ({
    question: {
        type : String,
        required : [true, "Behavioral question is required"],
    },
    intention : {
        type : String,
        required : [true, "Intention is required"],
    },
    answer : {
        type : String,
        required : [true, "Answer is required"],
    }
}, { _id : false
})

const technicalQuestionSchema = new mongoose.Schema ({
    question: {
        type : String,
        required : [true, "Technical question is required"],
    },
    intention : {
        type : String,
        required : [true, "Intention is required"],
    },
    answer : {
        type : String,
        required : [true, "Answer is required"],
    }
}, { _id : false
})


const interviewReportSchema = new mongoose.Schema ({
    jobDescription : {
        type: String,
        required: [true, "Job description is required"],
    },
    resume : {
        type : String, 

    },
    selfDescription : {
        type : String,
    },
    matchScore : {
        type : Number,
        min : 0,
        max : 100,
    },
    technicalQuestions : [technicalQuestionSchema],
    behavioralQuestions : [behavioralQuestionSchema],
    skillGaps : [skillGapSchema],
    preparationPlan : [preparationPlanSchema],
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "user",
        required: [true, "User is required"],
    },
    title: {
        type: String,
        required: [true, "Job title is required"],
    },
    isFallback: {
        type: Boolean,
        default: null,
    },
    aiStatus: {
        type: String,
        enum: ["ai", "fallback", "unknown"],
        default: "unknown",
    },
}, { timestamps: true });

interviewReportSchema.index({ user: 1, createdAt: -1 });


const interviewReportModel = mongoose.model("InterviewReport", interviewReportSchema)

module.exports = interviewReportModel;