
//TEST THE TOKEN GENERATED
const testToken = async ()=>{
    try{
        const token = await generateMpesaToken();
        console.log("Access token generated successfully!")
        console.log(token);


    } catch (error){
        console.error("Error generating access token:", error.message);
    }
}
testToken();