require('dotenv').config();
const { validateJwtSecret } = require('./src/config/jwtSecret');

// Validate cryptographic secret before accepting traffic
validateJwtSecret();

const app = require('./src/app');
const connectDB = require('./src/config/database');

connectDB();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
