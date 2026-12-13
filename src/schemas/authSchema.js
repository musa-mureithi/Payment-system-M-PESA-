import {z} from "zod";

export const registerSchema = z.object({
    email: z.string().email("Invalid email format"),
    password: z.string()
    .min(8,{message: "The password is required and must be at least 8 characters long"})
    .max(100,{message: "The password cannot exceed 100 characters"})
    .regex(/[A-Z]/, {message: "Password must contain at least one uppercase letter"})
    .regex(/[a-z]/, {message: "Password must contain at least one lowercase letter"})
    .regex(/[0-9]/, {message: "Password must contain at least one number"})
    .regex(/[^A-Za-z0-9]/, {message: "Password must contain at least one special character"}), 

    first_name: z.string()
    .min(3,{message: "The first name is required and must be at least 3 characters long"})
    .max(50,{message: "The first name cannot exceed 50 characters"}),
    last_name: z.string()
    .min(3,{message: "The last name is required and must be at least 3 characters long"})
    .max(50,{message: "The last name cannot exceed 50 characters"})
})

export const loginSchema = z.object({
    email: z.string().email("Invalid email format"),
    password: z.string().min(8, {message: "The password is required and must be at least 8 characters long"})
})
// ADMIN DASHBOARD CREATE USER
export const createUserSchema = z.object({
    first_name: z.string().min(3),
    last_name: z.string().min(3),
    email: z.string().email(),
    password: z.string()
    .min(8,{message: "The password is required and must be at least 8 characters long"})
    .max(100,{message: "The password cannot exceed 100 characters"})
    .regex(/[A-Z]/, {message: "Password must contain at least one uppercase letter"})
    .regex(/[a-z]/, {message: "Password must contain at least one lowercase letter"})
    .regex(/[0-9]/, {message: "Password must contain at least one number"})
    .regex(/[^A-Za-z0-9]/, {message: "Password must contain at least one special character"}),
});


export const updateProfileSchema = z.object({
    first_name: z.string()
    .min(3,{message: "The first name is required and must be at least 3 characters long"})
    .max(50,{message: "The first name cannot exceed 50 characters"}),
    last_name: z.string()
    .min(3,{message: "The last name is required and must be at least 3 characters long"})
    .max(50,{message: "The last name cannot exceed 50 characters"}),
    email: z.string().email("Invalid email format"),
    password: z.string()
    .min(8,{message: "The password is required and must be at least 8 characters long"})
    .max(100,{message: "The password cannot exceed 100 characters"})
    .regex(/[A-Z]/, {message: "Password must contain at least one uppercase letter"})
    .regex(/[a-z]/, {message: "Password must contain at least one lowercase letter"})
    .regex(/[0-9]/, {message: "Password must contain at least one number"})
    .regex(/[^A-Za-z0-9]/, {message: "Password must contain at least one special character"}),

})

