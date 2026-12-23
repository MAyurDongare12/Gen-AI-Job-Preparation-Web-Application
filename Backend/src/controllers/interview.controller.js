const pdfWorker = require('../workers/pdfParse.worker');
const { PdfParseTimeoutError } = pdfWorker;
const mongoose = require('mongoose');
const aiService = require('../services/ai.service');
const {
    generateResumePdf,
    getStructuredResumeData,
    calculateAtsScore,
    evaluateMockAnswer,
    gradeStarAnswer,
    simulateSalaryNegotiation,
    getCompanyIntelligence,
    auditPortfolio,
    validatePortfolioSubmission,
    generateReferralOutreach
} = aiService;
const interviewReportModel = require("../models/interviewReport.model");
const userModel = require("../models/user.model");
const { sendControllerError } = require("../utils/errorResponse");
const { normalizeOfferCurrency, validateNonNegativeNumber } = require("../utils/salaryCurrency");

const MAX_JOB_DESCRIPTION_LENGTH = 10000;
const MAX_SELF_DESCRIPTION_LENGTH = 10000;
const DEFAULT_REPORT_PAGE = 1;
const DEFAULT_REPORT_LIMIT = 50;
const MAX_REPORT_LIMIT = 50;
const ALLOWED_SKILL_GAP_SEVERITIES = new Set(['low', 'medium', 'high']);

class ReportValidationError extends Error {
    constructor(message, statusCode = 422) {
        super(message);
        this.name = 'ReportValidationError';
        this.statusCode = statusCode;
    }
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeQuestionList(rawQuestions, fieldName) {
    if (!Array.isArray(rawQuestions)) {
        throw new ReportValidationError(`Generated report field "${fieldName}" must be an array.`);
    }

    const normalized = [];
    for (const entry of rawQuestions) {
        if (!isPlainObject(entry)) continue;
        const question = typeof entry.question === 'string' ? entry.question.trim() : '';
        const intention = typeof entry.intention === 'string' ? entry.intention.trim() : '';
        const answer = typeof entry.answer === 'string' ? entry.answer.trim() : '';
        if (!question || !intention || !answer) continue;
        normalized.push({ question, intention, answer });
    }

    if (normalized.length === 0) {
        throw new ReportValidationError(`Generated report field "${fieldName}" must contain at least one valid question entry.`);
    }

    return normalized;
}

function normalizeSkillGapList(rawSkillGaps) {
    if (!Array.isArray(rawSkillGaps)) {
        throw new ReportValidationError('Generated report field "skillGaps" must be an array.');
    }

    const normalized = [];
    for (const entry of rawSkillGaps) {
        if (!isPlainObject(entry)) continue;
        const skill = typeof entry.skill === 'string' ? entry.skill.trim() : '';
        const severity = typeof entry.severity === 'string' ? entry.severity.trim().toLowerCase() : '';
        if (!skill || !ALLOWED_SKILL_GAP_SEVERITIES.has(severity)) continue;
        normalized.push({ skill, severity });
    }

    if (rawSkillGaps.length > 0 && normalized.length === 0) {
        throw new ReportValidationError('Generated report field "skillGaps" contained no entries with valid skill and severity values.');
    }

    return normalized;
}

function normalizePreparationPlanList(rawPlan) {
    if (!Array.isArray(rawPlan)) {
        throw new ReportValidationError('Generated report field "preparationPlan" must be an array.');
    }

    const normalized = [];
    for (const entry of rawPlan) {
        if (!isPlainObject(entry)) continue;
        const day = entry.day;
        const focus = typeof entry.focus === 'string' ? entry.focus.trim() : '';
        if (typeof day !== 'number' || !Number.isFinite(day) || !Number.isInteger(day) || day < 1) {
            continue;
        }
        if (!focus || !Array.isArray(entry.tasks)) continue;

        const tasks = entry.tasks
            .filter((task) => typeof task === 'string' && task.trim().length > 0)
            .map((task) => task.trim());

        if (tasks.length === 0) continue;
        normalized.push({ day, focus, tasks });
    }

    if (normalized.length === 0) {
        throw new ReportValidationError('Generated report field "preparationPlan" must contain at least one valid preparation day.');
    }

    return normalized;
}

/**
 * Validates AI report output and constructs a strict whitelisted persistence payload
 * where authenticated user ownership, resume text, and candidate inputs are server-authoritative.
 */
function buildValidatedInterviewReportPayload({ aiReport, userId, resumeText, selfDescription, jobDescription }) {
    if (!isPlainObject(aiReport)) {
        throw new ReportValidationError('Generated interview report must be a valid object.');
    }

    const { matchScore } = aiReport;
    if (typeof matchScore !== 'number' || !Number.isFinite(matchScore) || matchScore < 0 || matchScore > 100) {
        throw new ReportValidationError('Generated report field "matchScore" must be a finite number between 0 and 100.');
    }

    const rawTitle = typeof aiReport.title === 'string' ? aiReport.title.trim() : '';
    const fallbackTitle = jobDescription
        ? `Prep: ${jobDescription.slice(0, 40).replace(/[\r\n]+/g, ' ').trim()}`
        : 'Interview Preparation Plan';
    const title = (rawTitle || fallbackTitle).slice(0, 200);

    const technicalQuestions = normalizeQuestionList(aiReport.technicalQuestions, 'technicalQuestions');
    const behavioralQuestions = normalizeQuestionList(aiReport.behavioralQuestions, 'behavioralQuestions');
    const skillGaps = normalizeSkillGapList(aiReport.skillGaps);
    const preparationPlan = normalizePreparationPlanList(aiReport.preparationPlan);
    let isFallback = null;
    let aiStatus = 'unknown';
    if (aiReport.isFallback === true || aiReport.aiStatus === 'fallback') {
        isFallback = true;
        aiStatus = 'fallback';
    } else if (aiReport.isFallback === false || aiReport.aiStatus === 'ai') {
        isFallback = false;
        aiStatus = 'ai';
    }

    return {
        user: new mongoose.Types.ObjectId(userId),
        resume: resumeText,
        selfDescription,
        jobDescription,
        title,
        matchScore,
        technicalQuestions,
        behavioralQuestions,
        skillGaps,
        preparationPlan,
        isFallback,
        aiStatus
    };
}

function parsePositiveIntParam(rawValue, paramName, defaultValue, maxValue = null) {
    if (rawValue === undefined) {
        return { value: defaultValue };
    }

    let parsed;
    if (typeof rawValue === 'number') {
        if (!Number.isInteger(rawValue) || !Number.isSafeInteger(rawValue) || rawValue < 1) {
            return { error: `Query parameter "${paramName}" must be a positive integer.` };
        }
        parsed = rawValue;
    } else if (typeof rawValue === 'string') {
        const trimmed = rawValue.trim();
        if (!trimmed || !/^\d+$/.test(trimmed)) {
            return { error: `Query parameter "${paramName}" must be a positive integer.` };
        }
        parsed = Number(trimmed);
        if (!Number.isSafeInteger(parsed) || parsed < 1) {
            return { error: `Query parameter "${paramName}" must be a positive integer.` };
        }
    } else {
        return { error: `Query parameter "${paramName}" must be a positive integer.` };
    }

    if (maxValue !== null && parsed > maxValue) {
        return { error: `Query parameter "${paramName}" must not exceed ${maxValue}.` };
    }

    return { value: parsed };
}

function parseReportPaginationQuery(query) {
    const safeQuery = isPlainObject(query) ? query : {};
    const pageResult = parsePositiveIntParam(safeQuery.page, 'page', DEFAULT_REPORT_PAGE);
    if (pageResult.error) {
        return { error: pageResult.error };
    }

    const limitResult = parsePositiveIntParam(safeQuery.limit, 'limit', DEFAULT_REPORT_LIMIT, MAX_REPORT_LIMIT);
    if (limitResult.error) {
        return { error: limitResult.error };
    }

    const skip = (pageResult.value - 1) * limitResult.value;
    if (!Number.isSafeInteger(skip)) {
        return { error: 'Pagination offset is too large.' };
    }

    return {
        page: pageResult.value,
        limit: limitResult.value,
        skip
    };
}

function requireValidObjectId(id, res, label = "identifier") {
    const strId = id == null ? '' : String(id).trim();
    if (!strId || !mongoose.Types.ObjectId.isValid(strId)) {
        res.status(400).json({
            message: `Invalid ${label}.`
        });
        return null;
    }
    return strId;
}

/**
 * @description Controller to generate interview report based on user self description, resume and job description.
 */

async function generateInterviewReportController(req, res) {
    try {
        let resumeText = "";
        if (req.file) {
            const buffer = req.file.buffer;
            if (!buffer || buffer.length < 5 || buffer.toString('utf8', 0, 4) !== '%PDF') {
                return res.status(400).json({
                    message: "Invalid file format. The uploaded file is not a valid PDF document."
                });
            }

            try {
                const resumeContent = await pdfWorker.parsePdfBufferWithTimeout(buffer);
                resumeText = (resumeContent.text || "").trim();
                if (!resumeText) {
                    return res.status(400).json({
                        message: "The uploaded PDF appears to be empty or contains only scanned images. Please upload a text-based PDF resume."
                    });
                }
            } catch (pdfErr) {
                if (pdfErr instanceof PdfParseTimeoutError || pdfErr?.code === 'PDF_PARSE_TIMEOUT') {
                    return sendControllerError(
                        res,
                        408,
                        "Resume PDF parsing timed out. Please upload a simpler, unencrypted text-based PDF.",
                        pdfErr,
                        "generateInterviewReportController.pdfParseTimeout"
                    );
                }
                return sendControllerError(
                    res,
                    400,
                    "Failed to parse the uploaded resume PDF. Please ensure it is an unencrypted, text-based PDF.",
                    pdfErr,
                    "generateInterviewReportController.pdfParse"
                );
            }
        }

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            })
        }

        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        const body = isPlainObject(req.body) ? req.body : {};
        const rawSelfDescription = body.selfDescription;
        const rawJobDescription = body.jobDescription;

        if (rawJobDescription !== undefined && rawJobDescription !== null && typeof rawJobDescription !== 'string') {
            return res.status(400).json({
                message: "Job description must be a valid text value."
            });
        }
        if (rawSelfDescription !== undefined && rawSelfDescription !== null && typeof rawSelfDescription !== 'string') {
            return res.status(400).json({
                message: "Self description must be a valid text value."
            });
        }

        // Trim and treat empty strings as missing
        let selfDescription = (rawSelfDescription || '').trim();
        const jobDescription = (rawJobDescription || '').trim();

        // Per the UI: "Either a Resume or a Self Description is required."
        // The job description is treated as the *target role* and is always required.
        if (!jobDescription) {
            return res.status(400).json({
                message: "Please paste the target job description in the left panel — it is required to tailor the interview plan."
            });
        }
        if (jobDescription.length > MAX_JOB_DESCRIPTION_LENGTH) {
            return res.status(400).json({
                message: `Job description exceeds the maximum allowed length of ${MAX_JOB_DESCRIPTION_LENGTH} characters.`
            });
        }
        if (selfDescription.length > MAX_SELF_DESCRIPTION_LENGTH) {
            return res.status(400).json({
                message: `Self description exceeds the maximum allowed length of ${MAX_SELF_DESCRIPTION_LENGTH} characters.`
            });
        }
        if (!selfDescription && !resumeText.trim()) {
            return res.status(400).json({
                message: "Please either upload a resume or fill in the self-description field."
            });
        }
        // If the user provided only one of resume / self-description, derive the other
        // so the AI still has something to work with.
        if (!selfDescription) selfDescription = "No self description provided.";
        if (!resumeText.trim()) resumeText = "No resume provided.";

        console.log("🔄 Calling generateInterviewReport with:", {
            resumeLength: resumeText.length,
            selfDescriptionLength: selfDescription.length,
            jobDescriptionLength: jobDescription.length
        });

        const interviewReportByAi = await aiService.generateInterviewReport({
            resume: resumeText,
            selfDescription,
            jobDescription
        });

        console.log(
            "✅ Generated report structure:",
            isPlainObject(interviewReportByAi) ? Object.keys(interviewReportByAi) : typeof interviewReportByAi
        );

        const validatedReportPayload = buildValidatedInterviewReportPayload({
            aiReport: interviewReportByAi,
            userId,
            resumeText,
            selfDescription,
            jobDescription
        });

        const interviewReport = await interviewReportModel.create(validatedReportPayload);

        res.status(201).json({
            message: "Interview report generated successfully",
            interviewReport
        });
    } catch (error) {
        if (error instanceof ReportValidationError) {
            return sendControllerError(
                res,
                error.statusCode,
                error.message,
                error,
                "generateInterviewReportController.validateAiReport"
            );
        }
        return sendControllerError(res, 500, "Failed to generate interview report", error, "generateInterviewReportController", {
            includeStack: true
        });
    }
}

/**
 * @description Controller to get interview report by interviewId.
 */
async function getInterviewReportByIdController(req, res) {
    try {
        const interviewId = requireValidObjectId(req.params?.interviewId, res, "interview report identifier");
        if (!interviewId) return;

        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            })
        }

        const interviewReport = await interviewReportModel.findOne({ _id: interviewId, user: new mongoose.Types.ObjectId(userId) })

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found."
            })
        }
        res.status(200).json({
            message: "Interview report fetched successfully",
            interviewReport
        })
    } catch (error) {
        return sendControllerError(res, 500, "Failed to fetch interview report", error, "getInterviewReportByIdController");
    }
}

/**
 * @description Controller to get all interview reports of logged in user.
 */
async function getAllInterviewReportsController(req, res) {
    try {
        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        const pagination = parseReportPaginationQuery(req.query);
        if (pagination.error) {
            return res.status(400).json({
                message: pagination.error
            });
        }

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            })
        }

        const filter = { user: new mongoose.Types.ObjectId(userId) };
        const [interviewReports, total] = await Promise.all([
            interviewReportModel.find(filter)
                .select("-resume -selfDescription -jobDescription -__v -technicalQuestions -behavioralQuestions -skillGaps -preparationPlan")
                .sort({ createdAt: -1 })
                .skip(pagination.skip)
                .limit(pagination.limit),
            interviewReportModel.countDocuments(filter)
        ]);

        const totalPages = total === 0 ? 0 : Math.ceil(total / pagination.limit);

        res.status(200).json({
            message: "Interview reports fetched successfully",
            interviewReports,
            pagination: {
                page: pagination.page,
                limit: pagination.limit,
                total,
                totalPages
            }
        })
    } catch (error) {
        return sendControllerError(res, 500, "Failed to fetch interview reports", error, "getAllInterviewReportsController");
    }
}


/**
 * @description Controller to genrate resume Pdf based on user self description, resume and job Description. 
 */
async function generateResumePdfController(req, res) {
    try {
        const interviewReportId = requireValidObjectId(req.params?.interviewReportId, res, "interview report identifier");
        if (!interviewReportId) return;

        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        // Pre-flight: database must be connected
        if (mongoose.connection.readyState !== 1) {
            console.error('MongoDB not connected. readyState:', mongoose.connection.readyState);
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            });
        }

        const interviewReport = await interviewReportModel.findOne({
            _id: interviewReportId,
            user: new mongoose.Types.ObjectId(userId)
        });

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found or unauthorized"
            });
        }

        const { resume, jobDescription, selfDescription } = interviewReport;

        let authenticatedUser = { fullName: '', email: '' };
        let candidateName = '';
        if (userId) {
            const userDoc = await userModel.findById(userId).select('fullName email');
            if (userDoc) {
                authenticatedUser = {
                    fullName: userDoc.fullName || '',
                    email: userDoc.email || ''
                };
                if (userDoc.fullName) {
                    candidateName = userDoc.fullName.trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
                }
            }
        }

        const pdfBuffer = await aiService.generateResumePdf({ resume, jobDescription, selfDescription, authenticatedUser });
        const rawTitle = interviewReport.title || 'Software_Engineer';
        const cleanTitle = rawTitle.replace(/[^a-zA-Z0-9_\-]/g, '_').replace(/_+/g, '_').slice(0, 35) || interviewReportId;
        const namePrefix = candidateName ? `${candidateName}_` : '';
        const filename = `Resume_${namePrefix}${cleanTitle}.pdf`;
        const disposition = req.query?.view === 'inline' ? 'inline' : 'attachment';

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
        res.setHeader("Content-Length", pdfBuffer.length);
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");
        res.end(pdfBuffer);
    } catch (error) {
        if (error && error.name === 'CastError') {
            return res.status(404).json({ message: "Interview report not found" });
        }
        if (error && (error.status === 503 || error.statusCode === 503)) {
            const retryAfter = Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds >= 1
                ? String(Math.ceil(error.retryAfterSeconds))
                : String(aiService.PDF_RETRY_AFTER_SECONDS || 5);
            res.setHeader('Retry-After', retryAfter);
            return sendControllerError(
                res,
                503,
                error.message || "PDF generation service is currently busy. Please try again shortly.",
                error,
                "generateResumePdfController.serviceUnavailable"
            );
        }
        return sendControllerError(res, 500, "Failed to generate resume PDF", error, "generateResumePdfController");
    }
}

/**
 * @description Controller to delete an interview report by interviewId.
 */
async function deleteInterviewReportController(req, res) {
    try {
        const interviewId = requireValidObjectId(req.params?.interviewId, res, "interview report identifier");
        if (!interviewId) return;

        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            });
        }

        const deletedReport = await interviewReportModel.findOneAndDelete({
            _id: interviewId,
            user: new mongoose.Types.ObjectId(userId)
        });

        if (!deletedReport) {
            return res.status(404).json({
                message: "Interview report not found or unauthorized."
            });
        }

        res.status(200).json({
            message: "Interview report deleted successfully",
            deletedId: interviewId
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to delete interview report", error, "deleteInterviewReportController");
    }
}

/**
 * @description Controller to get parsed ATS structured resume data and ATS score breakdown
 */
async function getAtsResumeDataController(req, res) {
    try {
        const interviewReportId = requireValidObjectId(req.params?.interviewReportId, res, "interview report identifier");
        if (!interviewReportId) return;

        const userId = requireValidObjectId(req.user?.id || req.user?._id, res, "user identifier");
        if (!userId) return;

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            });
        }

        const interviewReport = await interviewReportModel.findOne({
            _id: interviewReportId,
            user: new mongoose.Types.ObjectId(userId)
        });

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found or unauthorized"
            });
        }

        const { resume, jobDescription, selfDescription } = interviewReport;
        let authenticatedUser = { fullName: '', email: '' };
        if (userId) {
            const userDoc = await userModel.findById(userId).select('fullName email');
            if (userDoc) {
                authenticatedUser = {
                    fullName: userDoc.fullName || '',
                    email: userDoc.email || ''
                };
            }
        }
        const resumeData = await getStructuredResumeData({ resume, jobDescription, selfDescription, authenticatedUser });
        const atsEvaluation = calculateAtsScore({ resumeData, jobDescription });

        res.status(200).json({
            message: "ATS resume data retrieved successfully",
            resumeData,
            atsScore: atsEvaluation.totalScore,
            atsStatus: atsEvaluation.status,
            atsMessage: atsEvaluation.message,
            atsBreakdown: atsEvaluation.breakdown
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to retrieve ATS resume data", error, "getAtsResumeDataController");
    }
}

/**
 * @description Controller to evaluate a mock interview answer and generate persona-specific feedback & follow-ups
 */
async function evaluateMockAnswerController(req, res) {
    try {
        const { interviewReportId, persona, question, answer, history, targetRole } = req.body;

        const cleanQuestion = String(question || '').trim();
        const cleanAnswer = String(answer || '').trim();

        if (!cleanQuestion || !cleanAnswer) {
            return res.status(400).json({
                message: "Both question and answer are required for evaluation"
            });
        }

        const hasExplicitRoleParam = targetRole !== undefined && targetRole !== null;
        let resolvedRole = hasExplicitRoleParam ? String(targetRole).trim() : '';
        const userId = req.user?.id || req.user?._id;

        // Optionally pull role title from authenticated user's own interview report if available
        if (
            interviewReportId &&
            mongoose.Types.ObjectId.isValid(interviewReportId) &&
            userId &&
            mongoose.Types.ObjectId.isValid(userId) &&
            mongoose.connection.readyState === 1
        ) {
            try {
                const report = await interviewReportModel.findOne({
                    _id: interviewReportId,
                    user: new mongoose.Types.ObjectId(userId)
                }).select('title');
                if (report && report.title && String(report.title).trim()) {
                    resolvedRole = String(report.title).trim();
                }
            } catch (err) {
                console.warn("Could not find report for role resolution:", err?.message || 'Unknown error');
            }
        }

        if (hasExplicitRoleParam && !resolvedRole) {
            return res.status(400).json({
                message: "Target role cannot be blank or whitespace-only."
            });
        }

        const evaluation = await evaluateMockAnswer({
            persona: persona || 'bar_raiser',
            question: cleanQuestion,
            answer: cleanAnswer,
            history: Array.isArray(history) ? history : [],
            targetRole: resolvedRole
        });

        res.status(200).json({
            message: "Mock answer evaluated successfully",
            evaluation
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to evaluate mock answer", error, "evaluateMockAnswerController");
    }
}

/**
 * @description Controller to evaluate a behavioral answer against STAR methodology and Google XYZ formula
 */
async function gradeStarAnswerController(req, res) {
    try {
        const { question, answer, targetRole } = req.body;

        const cleanQuestion = String(question || '').trim();
        const cleanAnswer = String(answer || '').trim();

        if (!cleanQuestion || !cleanAnswer) {
            return res.status(400).json({
                message: "Both question and answer are required for STAR evaluation"
            });
        }

        const hasExplicitRoleParam = targetRole !== undefined && targetRole !== null;
        const cleanRole = hasExplicitRoleParam ? String(targetRole).trim() : '';
        if (hasExplicitRoleParam && !cleanRole) {
            return res.status(400).json({
                message: "Target role cannot be blank or whitespace-only."
            });
        }

        const evaluation = await gradeStarAnswer({
            question: cleanQuestion,
            answer: cleanAnswer,
            targetRole: cleanRole
        });

        res.status(200).json({
            message: "STAR answer evaluated successfully",
            evaluation
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to evaluate STAR answer", error, "gradeStarAnswerController");
    }
}

/**
 * @description Controller to simulate salary negotiation, market benchmarking, and counter-offer drafting
 */
async function salaryNegotiationController(req, res) {
    try {
        const { role, location, yoe, currency, currentOffer, userMessage, history, candidateName: explicitCandidateName } = req.body;

        const normalizedCurrency = normalizeOfferCurrency(currency, 'USD');
        if (!normalizedCurrency) {
            return res.status(400).json({
                message: "Unsupported currency. Please select INR or USD."
            });
        }

        if (!role || !String(role).trim() || !currentOffer || typeof currentOffer !== 'object') {
            return res.status(400).json({
                message: "Target role title and a valid base salary are required."
            });
        }

        const baseCheck = validateNonNegativeNumber(currentOffer.base, 'Base salary', { requiredPositive: true });
        if (!baseCheck.valid) {
            return res.status(400).json({
                message: "Target role title and a valid base salary are required."
            });
        }

        const bonusCheck = validateNonNegativeNumber(currentOffer.bonus, 'Annual performance bonus (%)', { max: 500 });
        const equityCheck = validateNonNegativeNumber(currentOffer.equity, 'Annualized equity / RSU value');
        const signonCheck = validateNonNegativeNumber(currentOffer.signon, 'One-time joining bonus');
        if (!bonusCheck.valid || !equityCheck.valid || !signonCheck.valid) {
            return res.status(400).json({
                message: bonusCheck.error || equityCheck.error || signonCheck.error
            });
        }

        let candidateName = explicitCandidateName ? String(explicitCandidateName).trim() : '';
        const userId = req.user?.id || req.user?._id;
        if (!candidateName && userId && mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(userId)) {
            const userDoc = await userModel.findById(userId).select('fullName');
            if (userDoc?.fullName) {
                candidateName = userDoc.fullName.trim();
            }
        }

        const hasYoe = yoe !== undefined && yoe !== null && String(yoe).trim() !== '';
        let normalizedYoe = null;
        if (hasYoe) {
            const parsedYoe = Number(String(yoe).trim());
            if (!Number.isFinite(parsedYoe) || parsedYoe < 0) {
                return res.status(400).json({
                    message: "Years of experience must be 0 or greater when provided."
                });
            }
            normalizedYoe = parsedYoe;
        }

        const result = await simulateSalaryNegotiation({
            role: String(role).trim(),
            location: location ? String(location).trim() : '',
            yoe: normalizedYoe,
            currency: normalizedCurrency,
            currentOffer: {
                base: baseCheck.value,
                bonus: bonusCheck.value,
                equity: equityCheck.value,
                signon: signonCheck.value
            },
            userMessage: userMessage || '',
            history: Array.isArray(history) ? history : [],
            candidateName
        });

        res.status(200).json({
            message: "Salary negotiation simulated successfully",
            data: result
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to simulate salary negotiation", error, "salaryNegotiationController");
    }
}

/**
 * @description Controller to get company insider interview loop breakdown & culture DNA
 */
async function getCompanyIntelligenceController(req, res) {
    try {
        const { companyName, role } = req.body;

        const cleanCompany = String(companyName || '').trim();
        const cleanRole = String(role || '').trim();

        if (!cleanCompany || !cleanRole) {
            return res.status(400).json({
                message: "Both target company name and target role are required."
            });
        }

        const data = await getCompanyIntelligence({
            companyName: cleanCompany,
            role: cleanRole
        });

        res.status(200).json({
            message: "Company intelligence retrieved successfully",
            data
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to retrieve company intelligence", error, "getCompanyIntelligenceController");
    }
}

/**
 * @description Controller to audit GitHub portfolio and code from a Staff Engineer lens
 */
async function auditPortfolioController(req, res) {
    try {
        const { repoUrl, codeSnippet, projectDescription, targetRole } = req.body;

        const validation = validatePortfolioSubmission({
            repoUrl,
            codeSnippet,
            projectDescription,
            targetRole
        });

        if (!validation.valid) {
            return res.status(400).json({
                message: validation.message
            });
        }

        const auditResult = await auditPortfolio({
            repoUrl: validation.cleanRepoUrl,
            codeSnippet: validation.cleanCodeSnippet,
            projectDescription: validation.cleanProjectDescription,
            targetRole: validation.cleanRole
        });

        if (auditResult?.auditStatus === 'ai_unavailable') {
            return res.status(503).json({
                message: auditResult.message || "AI portfolio evaluation is temporarily unavailable. Please try again shortly.",
                data: auditResult
            });
        }

        res.status(200).json({
            message: "Portfolio audited successfully",
            data: auditResult
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to audit portfolio", error, "auditPortfolioController");
    }
}

/**
 * @description Controller to generate 3-tier referral outreach campaigns
 */
async function generateReferralOutreachController(req, res) {
    try {
        const { candidateBackground, targetCompany, targetRole, recipientType, hookDetails } = req.body;

        const cleanCompany = String(targetCompany || '').trim();
        const cleanRole = String(targetRole || '').trim();

        if (!cleanCompany || !cleanRole) {
            return res.status(400).json({
                message: "Both target company and target role are required."
            });
        }

        const outreachPlan = await generateReferralOutreach({
            candidateBackground: String(candidateBackground || '').trim(),
            targetCompany: cleanCompany,
            targetRole: cleanRole,
            recipientType: recipientType || 'all',
            hookDetails: String(hookDetails || '').trim()
        });

        res.status(200).json({
            message: "Referral outreach generated successfully",
            data: outreachPlan
        });
    } catch (error) {
        return sendControllerError(res, 500, "Failed to generate referral outreach", error, "generateReferralOutreachController");
    }
}

module.exports = {
    generateInterviewReportController,
    getInterviewReportByIdController,
    getAllInterviewReportsController,
    generateResumePdfController,
    deleteInterviewReportController,
    getAtsResumeDataController,
    evaluateMockAnswerController,
    gradeStarAnswerController,
    salaryNegotiationController,
    getCompanyIntelligenceController,
    auditPortfolioController,
    generateReferralOutreachController,
    buildValidatedInterviewReportPayload,
    MAX_JOB_DESCRIPTION_LENGTH,
    MAX_SELF_DESCRIPTION_LENGTH,
    DEFAULT_REPORT_PAGE,
    DEFAULT_REPORT_LIMIT,
    MAX_REPORT_LIMIT
};