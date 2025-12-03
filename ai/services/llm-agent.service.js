const {
  getGeminiClient,
  isGeminiConfigured,
  GEMINI_MODEL,
} = require("./genai-client");
const SYSTEM_PROMPT = require("../system-prompt");

const MAX_RETRIES = 2;
const RETRY_DELAY = 2000; // 2 seconds
const MAX_HISTORY_MESSAGES = 12;

// Sleep helper
// دالة بسيطة تعمل delay بدون blocking.
// هتستخدمها في retry.
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * تحويل حالة العقار لنص عربي واضح
 */
function getAvailabilityStatus(status) {
  const statusMap = {
    available: "✅ متاح للبيع/الإيجار",
    sold: "❌ تم بيعه - غير متاح",
    rented: "❌ تم تأجيره - غير متاح",
    "under-construction": "🏗️ تحت الإنشاء - متاح للحجز",
    completed: "✅ مكتمل - متاح",
    planned: "📋 مخطط - قريباً",
  };
  return statusMap[status] || "✅ متاح";
}

/**
 * Generate AI response using OpenAI chat completions (defaults to gpt-4o-mini)
 * @param {String} userQuery - User's question
 * @param {Array} retrievedProperties - Properties from vector search
 * @returns {Promise<String>} AI-generated response in Arabic
 */
const toPlainText = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return value.toString();
  return "";
};

const formatConversationHistory = (history = []) => {
  if (!Array.isArray(history) || history.length === 0) {
    return "";
  }

  return history
    .slice(-MAX_HISTORY_MESSAGES)
    .map((message, index) => {
      if (!message) return null;
      const role = message.role === "assistant" ? "المساعد" : "العميل";
      const content = toPlainText(message.content || message.text).trim();
      if (!content) return null;
      return `${index + 1}. ${role}: ${content}`;
    })
    .filter(Boolean)
    .join("\n");
};

/**
 * Generate AI response using Google Gemini
 * @param {String} userQuery - User's question
 * @param {Array} retrievedProperties - Properties from vector search
 * @param {Array} conversationHistory - Previous conversation turns [{ role: 'user'|'assistant', content: '...' }]
 * @param {String} memorySummary - Summary of previous conversations from memory
 * @param {String} negotiationsContext - Context about user's active negotiations
 * @returns {Promise<String>} AI-generated response in Arabic
 */
async function generateAIResponse(userQuery, retrievedProperties, conversationHistory = [], memorySummary = "", negotiationsContext = "") {
  let lastError;
  
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`\n🔧 === Gemini Generation Attempt ${attempt}/${MAX_RETRIES} ===`);
      const historyContext = formatConversationHistory(conversationHistory);
      
      // Format properties data for the AI
      const propertiesContext = retrievedProperties
        .map((prop, index) => {
          // تحديد حالة التوفر
          const availabilityStatus = getAvailabilityStatus(prop.status);
          
          return `
🏢 **عقار ${index + 1}:**
- معرف العقار (ID): ${prop._id || "غير محدد"}
- العنوان: ${prop.title || "غير محدد"}
- الوصف: ${prop.description || "غير متوفر"}
- السعر: ${prop.price ? prop.price.toLocaleString() : "غير محدد"} جنيه
- الموقع: ${prop.location?.city || "غير محدد"} - ${prop.location?.area || ""}
- النوع: ${prop.type || "غير محدد"}
- غرف النوم: ${prop.bedrooms || 0}
- الحمامات: ${prop.bathrooms || 0}
- المساحة: ${prop.area || "غير محددة"} متر مربع
- نوع العرض: ${prop.listingStatus || "غير محددة"}
- حالة التوفر: ${availabilityStatus}
- درجة التطابق: ${prop.score ? (prop.score * 100).toFixed(1) + "%" : "N/A"}
          `.trim();
        })
        .join("\n\n---\n\n");

      const contextMessage =
        retrievedProperties.length > 0
          ? `
إليك العقارات المتاحة التي تطابق استفسار العميل:

${propertiesContext}

---

استخدم هذه المعلومات فقط للرد على سؤال العميل.
`
          : `
لم يتم العثور على عقارات مطابقة في قاعدة البيانات.
اعتذر للعميل بلطف واقترح توسيع معايير البحث.
`;

      // Get Gemini client
      console.log("🔑 Initializing Gemini client...");
      const client = getGeminiClient();
      if (!client) {
        throw new Error("Google AI not configured - missing API key");
      }
      console.log("✅ Gemini client initialized");
      
      // Combine system prompt with context and user query
      const conversationContext = historyContext
        ? `سياق المحادثة السابقة:\n${historyContext}\n\n---\n\n`
        : "";

      // Add memory summary if available
      const memoryContext = memorySummary
        ? `ملخص المحادثات السابقة:\n${memorySummary}\n\n---\n\n`
        : "";

      // Add negotiations context if available
      const negotiationsInfo = negotiationsContext
        ? `معلومات عن مفاوضات العميل الحالية:\n${negotiationsContext}\n\n---\n\n`
        : "";

      const fullPrompt = `${SYSTEM_PROMPT}\n\n${memoryContext}${negotiationsInfo}${conversationContext}${contextMessage}\n\nسؤال العميل الحالي: ${userQuery}`;
      
      console.log(`📝 Prompt prepared (${fullPrompt.length} chars, ${retrievedProperties.length} properties)`);
      console.log(`🤖 Calling model: ${GEMINI_MODEL}`);
      console.log("📤 Sending request to Gemini API...");
      
      const response = await client.models.generateContent({
        model: GEMINI_MODEL,
        contents: fullPrompt,
      });
      
      console.log("📥 Received response from Gemini");
      
      const aiResponse = response.text;
      console.log(`✅ Response text extracted (${aiResponse.length} chars)`);

      if (!aiResponse || aiResponse.trim().length === 0) {
        throw new Error("Empty response from Gemini");
      }

      console.log("✅ AI response generated successfully (Gemini)\n");
      return aiResponse;
      
    } catch (error) {
      lastError = error;
      
      console.error(`\n❌ === Error in Attempt ${attempt}/${MAX_RETRIES} ===`);
      console.error(`Error Type: ${error.constructor.name}`);
      console.error(`Error Message: ${error.message}`);
      if (error.stack) {
        console.error(`Stack Trace: ${error.stack.split('\n').slice(0, 3).join('\n')}`);
      }
      
      const isRateLimitError = error.message?.includes("429") || error.message?.includes("quota");
      const isServerError = error.message?.includes("503") || error.message?.includes("500");
      const is404Error = error.message?.includes("404");
      const shouldRetry = (isRateLimitError || isServerError) && attempt < MAX_RETRIES;
      
      if (is404Error) {
        console.error(`🔴 Model "${GEMINI_MODEL}" not found. Available models may be: gemini-pro, gemini-1.5-pro`);
      } else if (isRateLimitError) {
        console.error(`⚠️  Rate limit hit - Attempt ${attempt}/${MAX_RETRIES}`);
      } else if (isServerError) {
        console.error(`⚠️  Server error - Attempt ${attempt}/${MAX_RETRIES}`);
      }
      
      if (shouldRetry) {
        const delayMs = RETRY_DELAY * attempt;
        console.log(`⏳ Retrying in ${delayMs}ms...`);
        await sleep(delayMs);
      } else {
        break;
      }
    }
  }
  
  console.error("\n❌ === All Retry Attempts Failed ===");
  console.error(`Final Error: ${lastError?.message || 'Unknown error'}\n`);
  throw lastError;
}

/**
 * Generate a follow-up question based on context
 * @param {String} previousQuery - User's previous question
 * @param {String} aiResponse - Previous AI response
 * @returns {Promise<String>} Suggested follow-up question
 */
async function generateFollowUpQuestion(previousQuery, aiResponse) {
  try {
    const client = getGeminiClient();
    if (!client) {
      return null;
    }
    
    const prompt = `أنت مساعد ذكي. قم بإنشاء سؤال متابعة مفيد باللغة العربية بناءً على المحادثة السابقة.

السؤال السابق: ${previousQuery}
الإجابة السابقة: ${aiResponse}

اقترح سؤال متابعة واحد ذكي يساعد العميل في اتخاذ قرار أفضل (جملة واحدة فقط).`;
    
    const response = await client.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
    });
    
    return response.text;
    
  } catch (error) {
    console.error("❌ Error generating follow-up question:", error.message);
    return null;
  }
}

module.exports = {
  generateAIResponse,
  generateFollowUpQuestion,
  isGeminiConfigured,
};
