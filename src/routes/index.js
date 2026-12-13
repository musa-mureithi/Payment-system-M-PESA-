import express from "express";
import paymentRoutes from "./paymentRoutes.js";
import authRoutes from"./authRoutes.js";

const apiRouter = express.Router();

//Mount the Routes
apiRouter.use("/payments", paymentRoutes);
apiRouter.use("/auth", authRoutes);

export default apiRouter;