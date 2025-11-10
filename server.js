// server.js

// Using ES module imports
import express from 'express';
import mongoose from 'mongoose'; 
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import session from 'express-session';
import cors from 'cors';
import bodyParser from 'body-parser';

// Load environment variables (assumes file is named .env)
dotenv.config();

// Fix __dirname workaround for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;

// --- CRITICAL: MongoDB Model Definitions ---
// Define basic Mongoose Schemas (replacing SQL tables)
const ProductSchema = new mongoose.Schema({
    id: { type: Number, required: true, unique: true },
    name: { type: String, required: true },
    description: { type: String, required: true },
    price: { type: Number, required: true },
    icon: { type: String, required: true },
});
const UserSchema = new mongoose.Schema({
    username: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true }, 
});
const CartSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    items: [{
        productId: { type: Number, required: true }, // Corresponds to Product.id
        quantity: { type: Number, default: 1, min: 1 },
    }],
});

const Product = mongoose.model('Product', ProductSchema);
const User = mongoose.model('User', UserSchema);
const Cart = mongoose.model('Cart', CartSchema);


// --- Middleware Setup ---
app.use(cors({
  origin: process.env.FRONTEND_ORIGIN || "http://localhost:8080", 
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));

app.use(bodyParser.json());
app.use(express.urlencoded({ extended: true }));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "fallback_secret_key_123",
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 1000 * 60 * 60 * 24, // 1 day
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "Lax",
    },
  })
);

// --- MongoDB Connection (Replaced MySQL Pool) ---
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/fashion_store';

mongoose.connect(MONGODB_URI)
  .then(() => console.log("✅ Connected to MongoDB"))
  .catch(err => console.error("❌ MongoDB connection failed:", err.message));


// --- Auth Middleware ---
const authenticateUser = (req, res, next) => {
  if (req.session.userId) next();
  else res.status(401).json({ message: "Unauthorized" });
};

// --- Routes ---

// Register (Uses User.create)
app.post("/api/register", async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password)
    return res.status(400).json({ message: "All fields are required" });

  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    
    // 🛑 MONGOOSE: Create a new user document
    const newUser = await User.create({ username, email, password: hashedPassword });

    req.session.userId = newUser._id; // Store MongoDB's ObjectId
    res.status(201).json({ message: "Account created", username });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: "Email already exists" }); // MongoDB duplicate key error
    console.error(err);
    res.status(500).json({ message: "Server error during registration" });
  }
});

// Login (Uses User.findOne)
app.post("/api/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ message: "Email and password required" });

  try {
    // 🛑 MONGOOSE: Find user by email
    const user = await User.findOne({ email });

    if (!user) return res.status(401).json({ message: "Invalid credentials" });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ message: "Invalid credentials" });

    req.session.userId = user._id; // Store MongoDB's unique ObjectId
    res.status(200).json({ message: "Login successful", username: user.username });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error during login" });
  }
});

// Logout (Unchanged)
app.post("/api/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ message: "Logout failed" });
    res.clearCookie("connect.sid");
    res.json({ message: "Logged out" });
  });
});

// Products (Uses Product.find)
app.get("/api/products", async (req, res) => {
  // GUARANTEED SAFE FALLBACK PRODUCT LIST
  const safeProducts = [
    { id: 1, name: "Wool Blend Trench", description: "A classic, warm wool-blend trench coat perfect for chilly evenings.", price: 189.99, icon: "🧥" }, 
    { id: 2, name: "Silk Scarf", description: "100% pure silk scarf with a vibrant geometric pattern.", price: 45.50, icon: "🧣" },
    { id: 3, name: "Leather Loafers", description: "Hand-stitched Italian leather loafers with a cushioned sole.", price: 125.00, icon: "👞" },
    { id: 4, name: "Statement Handbag", description: "A premium quilted handbag with gold-plated hardware.", price: 220.00, icon: "👜" },
  ];
  
  try {
    // 🛑 MONGOOSE: Find all products and convert to plain array
    let products = await Product.find({}, { _id: 0, __v: 0 }).lean();
    
    if (products.length === 0) {
        // If the collection is empty, use the safe list
        console.warn("⚠️ Product collection empty. Returning internal safe data.");
        // Optional: Seed the database with safe products if empty
        // await Product.insertMany(safeProducts);
        products = safeProducts;
    }

    res.json(products);
  } catch (err) {
    console.error("Error fetching products:", err);
    // If query fails, send the internal safe list
    res.status(200).json(safeProducts); 
  }
});

// Cart: Fetch items (GET /api/cart)
app.get("/api/cart", authenticateUser, async (req, res) => {
  try {
    // 🛑 MONGOOSE: Find the user's cart
    const cart = await Cart.findOne({ userId: req.session.userId });

    if (!cart || cart.items.length === 0) {
        return res.json([]);
    }

    // Get the product IDs from the cart items
    const productIds = cart.items.map(item => item.productId);
    
    // Find all corresponding product details
    const productDetails = await Product.find({ id: { $in: productIds } }).lean();

    // Map cart items with full product details
    const cartItems = cart.items.map(item => {
        const detail = productDetails.find(p => p.id === item.productId) || {};
        return {
            id: item.productId, // Use productId as the ID for the frontend
            name: detail.name || 'Unknown Product',
            price: detail.price || 0,
            quantity: item.quantity,
            icon: detail.icon || '❓'
        };
    });

    res.json(cartItems);
  } catch (err) {
    console.error("Error fetching cart:", err);
    res.status(500).json({ message: "Failed to get cart" });
  }
});

// Cart: Add/Update item (POST /api/cart)
app.post("/api/cart", authenticateUser, async (req, res) => {
  const { productId, quantity = 1 } = req.body;
  const userId = req.session.userId;

  if (!productId) return res.status(400).json({ message: "Product ID required" });

  try {
    // 1. Check if the product exists
    const productCheck = await Product.findOne({ id: productId });
    if (!productCheck) return res.status(404).json({ message: "Product not found" });

    // 2. Try to increment quantity if item already exists
    const updateExisting = await Cart.findOneAndUpdate(
        { userId, 'items.productId': productId },
        { $inc: { 'items.$.quantity': quantity } }, // $ operator targets the matched element
        { new: true }
    );

    if (updateExisting) {
        return res.json({ message: "Cart updated" });
    }

    // 3. Item not found, push a new item (upsert creates cart if none exists)
    await Cart.findOneAndUpdate(
        { userId },
        { $push: { items: { productId, quantity } } },
        { upsert: true }
    );
    
    res.json({ message: "Item added to cart" });

  } catch (err) {
    console.error("Error updating cart:", err);
    res.status(500).json({ message: "Failed to update cart" });
  }
});

// Cart: Update or Remove item (PATCH /api/cart)
app.patch("/api/cart", authenticateUser, async (req, res) => {
  const { productId, newQuantity } = req.body;
  const userId = req.session.userId;

  if (!productId || newQuantity === undefined) return res.status(400).json({ message: "Product ID and new quantity required" });

  try {
    if (newQuantity <= 0) {
      // Remove item entirely
      await Cart.updateOne(
        { userId },
        { $pull: { items: { productId } } }
      );
      res.json({ message: "Item removed" });
    } else {
      // Update quantity
      await Cart.updateOne(
        { userId, 'items.productId': productId },
        { $set: { 'items.$.quantity': newQuantity } }
      );
      res.json({ message: "Cart updated" });
    }
  } catch (err) {
    console.error("Error manipulating cart item:", err);
    res.status(500).json({ message: "Failed to update cart" });
  }
});

// Serve frontend
const frontendPath = __dirname; 

app.use(express.static(frontendPath));
app.get(/.*/, (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Error handler
app.use((err, req, res, next) => {
  console.error("Server Error:", err.stack);
  res.status(500).json({ message: "Server error", error: err.message });
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});