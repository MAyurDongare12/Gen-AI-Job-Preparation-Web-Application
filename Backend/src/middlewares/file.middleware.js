const multer = require('multer');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024 // 5MB max
    },
    fileFilter: (req, file, cb) => {
        const isPdfMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/x-pdf';
        const isPdfExt = typeof file.originalname === 'string' && file.originalname.toLowerCase().endsWith('.pdf');

        if (isPdfMime && isPdfExt) {
            cb(null, true);
        } else {
            const err = new Error("Invalid file format. Only text-based PDF documents (.pdf) up to 5MB are supported.");
            err.status = 400;
            cb(err, false);
        }
    }
});

module.exports = upload;