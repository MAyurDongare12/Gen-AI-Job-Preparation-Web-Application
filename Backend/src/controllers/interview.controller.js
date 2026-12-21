const pdfParse = require('pdf-parse');
const mongoose = require('mongoose');
const {
    generateInterviewReport,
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
} = require('../services/ai.service');
const interviewReportModel = require("../models/interviewReport.model");
const userModel = require("../models/user.model");
const { sendControllerError } = require("../utils/errorResponse");
const { normalizeOfferCurrency, validateNonNegativeNumber } = require("../utils/salaryCurrency");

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
                const resumeContent = await pdfParse(buffer);
                resumeText = (resumeContent.text || "").trim();
                if (!resumeText) {
                    return res.status(400).json({
                        message: "The uploaded PDF appears to be empty or contains only scanned images. Please upload a text-based PDF resume."
                    });
                }
            } catch (pdfErr) {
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

        let { selfDescription, jobDescription } = req.body

        // Trim and treat empty strings as missing
        selfDescription = (selfDescription || '').trim()
        jobDescription = (jobDescription || '').trim()

        // Per the UI: "Either a Resume or a Self Description is required."
        // The job description is treated as the *target role* and is always required.
        if (!jobDescription) {
            return res.status(400).json({
                message: "Please paste the target job description in the left panel — it is required to tailor the interview plan."
            })
        }
        if (!selfDescription && !resumeText.trim()) {
            return res.status(400).json({
                message: "Please either upload a resume or fill in the self-description field."
            })
        }
        // If the user provided only one of resume / self-description, derive the other
        // so the AI still has something to work with.
        if (!selfDescription) selfDescription = "No self description provided."
        if (!resumeText.trim()) resumeText = "No resume provided."

        console.log("🔄 Calling generateInterviewReport with:", {
            resumeLength: resumeText.length,
            selfDescriptionLength: selfDescription.length,
            jobDescriptionLength: jobDescription.length
        })

        const interviewReportByAi = await generateInterviewReport({
            resume: resumeText,
            selfDescription,
            jobDescription
        })

        console.log("✅ Generated report structure:", Object.keys(interviewReportByAi))

        const reportTitle = (interviewReportByAi && interviewReportByAi.title)
            || (jobDescription ? `Prep: ${jobDescription.slice(0, 40).replace(/[\r\n]+/g, ' ').trim()}` : "Interview Preparation Plan");

        const interviewReport = await interviewReportModel.create({
            user: new mongoose.Types.ObjectId(userId),
            resume: resumeText,
            selfDescription,
            jobDescription,
            ...interviewReportByAi,
            title: reportTitle
        });

        res.status(201).json({
            message: "Interview report generated successfully",
            interviewReport
        })
    } catch (error) {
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

        if (mongoose.connection.readyState !== 1) {
            return res.status(503).json({
                message: "Database is temporarily unavailable. Please try again in a moment."
            })
        }

        const interviewReports = await interviewReportModel.find({ user: new mongoose.Types.ObjectId(userId) })
            .select("-resume -selfDescription -jobDescription -__v -technicalQuestions -behavioralQuestions -skillGaps -preparationPlan")
            .sort({ createdAt: -1 })

        res.status(200).json({
            message: "Interview reports fetched successfully",
            interviewReports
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

        const pdfBuffer = await generateResumePdf({ resume, jobDescription, selfDescription, authenticatedUser });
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
    generateReferralOutreachController
};