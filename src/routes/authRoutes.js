import express from "express";

import {
    registerUser,
    loginUser,
    logoutUser,
    getUserProfile,
    updateUserProfile
} from "../controllers/authController.js";

import validate from "../middleware/validate.js";
import authenticate from "../middleware/authMiddleware.js";
import { 
    registerSchema, 
    loginSchema, 
    updateProfileSchema 
} from "../schemas/authSchema.js";

const router = express.Router();

// Routes
router.post("/register", validate(registerSchema), registerUser);
router.post("/login", validate(loginSchema), loginUser);

router.get("/profile/:id",authenticate, getUserProfile);
router.put("/update/:id",authenticate, validate(updateProfileSchema), updateUserProfile);
router.post("/logout",authenticate,  logoutUser);


export default router;