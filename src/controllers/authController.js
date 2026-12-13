import prisma from"../config/db.js";
import bcrypt from "bcrypt";
import generateToken from "../utils/generateToken.js";


//REGISTER USER
export const registerUser = async (req, res) => {
    try {
        const { first_name, last_name, email, password } = req.body;

        if (!first_name || !last_name || !email || !password) {
            return res.status(400).json({
                error: "First name, last name, email and password are required"
            });
        }
        else if(await prisma.user.findUnique({ where: { email } })) {
            return res.status(400).json({
                error: "User with this email already exists"
            });
        }

        // Hash the password
        const hashedPassword = await bcrypt.hash(password, 10);

        // Create user
        const user = await prisma.user.create({
            data: {
                first_name,
                last_name,
                email,
                password: hashedPassword
            }
        });

        return res.status(201).json({
            message: "User registered successfully",
            user: {
                id: user.id,
                first_name: user.first_name,
                last_name: user.last_name,
                email: user.email
            }
        });

    } catch (error) {
        console.error(error);

        return res.status(500).json({
            error: "Something went wrong while registering the user"
        });
    }
};

//LOGIN USER
export const loginUser = async(req, res)=>{
    try{
        const {email, password} = req.body;
        if(!email || !password){
            return res.status(400).json({err: "Email and password are required"});
        }
        const user = await prisma.user.findUnique({
            where: {
                email
            }
        });
        if(!user){
            return res.status(401).json({message: "Invalid email"});
        }
        // Here you would typically compare the provided password with the hashed password
        const passwordMatch = await bcrypt.compare(password, user.password);
        if(!passwordMatch){
            return res.status(401).json({message: "Invalid password"});
        }
        
        //Generate JWT
        const token =generateToken(user);
         return res.status(200).json({
            message: " logged in successfully",
            token,
            user:{
                id: user.id,
                first_name: user.first_name,
                last_name: user.last_name,
                email: user.email
            }
        });
    } catch (error) {
        console.error(error);
        if(res.headersSent){
            return;
        }
       return res.status(500).json({err: "login failed"});
    }
}

//LOGOUT USER
export const logoutUser = async(req, res)=>{
    try{
        // Here you would typically handle the logout logic, such as clearing cookies or tokens
        res.status(200).json({msg: "User logged out successfully"});
    } catch (error) {
        console.error(error);
        res.status(500).json({err: "Logout failed"});
    }
}


//GET USER PROFILE
export const getUserProfile = async (req, res) => {
    try {
        const userId = Number(req.params.id);

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true, 
                first_name: true,
                last_name: true,
                email: true
            }
        });

        if (!user) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        return res.status(200).json({ user });

    } catch (error) {
        console.error(error);
        return res.status(500).json({
            message: "Failed to retrieve user"
        });
    }
};

//UPDATE USER PROFILE
export const updateUserProfile = async (req, res) => {
    try {
        const userId = req.user.id;

        const { first_name, last_name, email, password } = req.body;

        // Check whether the email belongs to another user
        if (email) {
            const existingUser = await prisma.user.findUnique({
                where: { email }
            });

            if (existingUser && existingUser.id !== userId) {
                return res.status(409).json({
                    error: "User with this email already exists"
                });
            }
        }

        // Prepare the data to update
        const updateData = {
            first_name,
            last_name,
            email
        };

        // Only hash the password if a new password was provided
        if (password) {
            updateData.password = await bcrypt.hash(password, 10);
        }

        const user = await prisma.user.update({
            where: {
                id: userId
            },
            data: updateData,
            select: {
                id: true,
                first_name: true,
                last_name: true,
                email: true,
                createdAt: true
            }
        });

        return res.status(200).json({
            message: "Profile updated successfully",
            user
        });

    } catch (error) {
        console.error(error);

        return res.status(500).json({
            error: "Internal server error"
        });
    }
};