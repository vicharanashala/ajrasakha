import random
import uuid
from datetime import datetime, timezone, timedelta
from app.database import get_db
from app.services.whatsapp_service import hash_phone
from app.services.flagging_service import run_flagging_pipeline_all
from app.services.digest_service import digest_service

SAMPLE_GDB_ENTRIES = [
    {
        "entry_id": "GDB-1001",
        "crop": "Cotton",
        "domain": "Pest & Disease Management",
        "question": "कपास में माहू (Aphids) और सफेद मक्खी का तुरंत उपचार कैसे करें?",
        "answer": "प्रति एकड़ 40 ग्राम थियामेथॉक्सम 25% WG (Thiamethoxam) को 150-200 लीटर पानी में घोलकर छिड़काव करें। यदि प्रकोप अधिक हो तो इमिडाक्लोप्रिड 17.8% SL (3 मिली प्रति 10 लीटर पानी) का इस्तेमाल करें। पत्तियों की निचली सतह पर छिड़काव अवश्य करें।",
        "state": "Maharashtra",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1002",
        "crop": "Cotton",
        "domain": "Soil & Nutrition",
        "question": "कपास में फूल और गूलर (Boll) झड़ना कैसे रोकें?",
        "answer": "गूलर झड़ने से रोकने के लिए 2% डीएपी (20 ग्राम प्रति लीटर) अथवा अल्फा नेफ्थाइल एसिटिक एसिड (प्लानोफिक्स) 4 मिली प्रति 15 लीटर पंप की दर से 15 दिन के अंतराल पर 2 बार छिड़काव करें। खेत में अधिक नमी या जलजमाव न होने दें।",
        "state": "Gujarat",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1003",
        "crop": "Cotton",
        "domain": "Soil & Nutrition",
        "question": "कपाशीमध्ये पातेगळ आणि बोनगळ थांबवण्यासाठी काय करावे?",
        "answer": "पातेगळ थांबवण्यासाठी प्लानोफिक्स ४ मिली प्रति १५ लिटर पाण्याचे पंपामध्ये मिसळून फवारणी करावी. सोबत ०:५२:३४ किंवा १३:००:४५ खत ५० ग्रॅम प्रति पंप फवारल्यास बोंडांचे पोषण चांगले होते.",
        "state": "Maharashtra",
        "language": "mr",
        "status": "active"
    },
    {
        "entry_id": "GDB-1004",
        "crop": "Cotton",
        "domain": "Pest & Disease Management",
        "question": "Bt कपास में 60 दिन बाद गुलाबी सुंडी (Pink Bollworm) का नियंत्रण कैसे करें?",
        "answer": "Bt कपास में पेक्टिनोफोरा गॉसिपिएला (Pectinophora gossypiella) के अंडों एवं नवजात लार्वा प्रबंधन हेतु क्लोरेंट्रानिलीप्रोल 18.5% w/w सस्पेंशन कंसंट्रेट (SC) 0.3 मिली/लीटर अथवा प्रोफेलोफॉस 50% EC 2 मिली/लीटर के साथ नॉन-आयनिक सर्फेक्टेंट मिलाकर तृतीयक चरण की इष्टतम आर्द्रता पर नोजल कोण 65 डिग्री रखकर सघन फोलियर अनुप्रयोग सुनिश्चित करें। पेरोमोन ट्रैप में 8 पतंगे/ट्रैप/रात सीमा मान पार होते ही तुरंत छिड़काव करें।",
        "state": "Maharashtra",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1005",
        "crop": "Soybean",
        "domain": "Pest & Disease Management",
        "question": "सोयाबीन में पीला मोजेक वायरस (Yellow Mosaic Virus) दिख रहा है, क्या छिड़कें?",
        "answer": "पीला मोजेक सफेद मक्खी (Whitefly) द्वारा फैलता है। संक्रमित पौधों को तुरंत उखाड़कर गड्ढे में दबाएं। सफेद मक्खी रोकथाम के लिए थायमेथॉक्सम + लैम्ब्डा-साइहलोथ्रिन (अलिका) 80 मिली प्रति एकड़ 150 लीटर पानी में मिलाकर स्प्रे करें। खेत के किनारों पर 15-20 पीले चिपचिपे कार्ड लगाएं।",
        "state": "Madhya Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1006",
        "crop": "Soybean",
        "domain": "Soil & Nutrition",
        "question": "सोयाबीन में दाना भरते समय कौन सा खाद देना चाहिए?",
        "answer": "फली बनते और दाना भरते समय यूरिया जमीन में न दें। प्रति एकड़ 1 किग्रा 00:52:34 अथवा 13:00:45 का 150 लीटर पानी में घोल बनाकर पर्णीय छिड़काव करें। इससे दाने चमकदार, सुडौल और भारी बनते हैं।",
        "state": "Madhya Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1007",
        "crop": "Soybean",
        "domain": "Pest & Disease Management",
        "question": "सोयाबीनवरील चक्रीभुंगा (Girdle Beetle) आणि शेंग अळीचे नियंत्रण कसे करावे?",
        "answer": "चक्रीभुंग्याच्या नियंत्रणासाठी क्लोरएंट्रानिलीप्रोल १८.५% एससी (कोराजन) ६० मिली प्रति एकर १५० लिटर पाण्यातून फवारावे. फवारणी करताना झाडाचे खोड व मुख्य फांद्या ओल्या होतील याची खात्री करावी.",
        "state": "Maharashtra",
        "language": "mr",
        "status": "active"
    },
    {
        "entry_id": "GDB-1008",
        "crop": "Wheat",
        "domain": "Weather & Irrigation",
        "question": "गेहूं में पहला और दूसरा पानी (सिंचाई) कब और कैसे देना चाहिए?",
        "answer": "गेहूं की क्रांतिक जड़ अवस्था (CRI) 21 दिन पर पहली सिंचाई 6 सेमी गहरी नहर जल स्तर से दें। तत्पश्चात टिलरिंग चरण पर 42वें दिन द्वितीय सिंचाई करें, बूटिंग अवस्था 65वें दिन, पुष्पन पर 85वें दिन तथा मिल्किंग अवस्था पर 105वें दिन कुल 5 बार 60-70 मिमी मानक प्रवाह दर से जल वितरण सुनिश्चित किया जाए। किसी भी दशा में जल स्तर में 15% से अधिक का विचलन अनुमन्य नहीं है।",
        "state": "Madhya Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1009",
        "crop": "Wheat",
        "domain": "Soil & Nutrition",
        "question": "गेहूं में कल्ले (Tillers) बढ़ाने के लिए क्या डालें?",
        "answer": "बुवाई के 21-25 दिन बाद पहली सिंचाई के तुरंत बाद प्रति एकड़ 30-35 किलो यूरिया और 5 किलो जिंक सल्फेट 33% मिलाकर डालें। यदि बढ़वार कमजोर हो तो सिंचाई के 4 दिन बाद 19:19:19 (1 किग्रा/एकड़) का स्प्रे करें।",
        "state": "Punjab",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1010",
        "crop": "Paddy",
        "domain": "Pest & Disease Management",
        "question": "వరిలో కాండం తొలుచు పురుగు (Stem Borer) నివారణ ఎలా?",
        "answer": "వరిలో కాండం తొలుచు పురుగు నివారణకు ఎకరానికి క్లోరాంట్రానిలిప్రోల్ 0.4% జి (ఫెర్టెరా) 4 కిలోలు లేదా కార్టాప్ హైడ్రోక్లోరైడ్ 4% జి 10 కిలోలు ఇసుకలో కలిపి చల్లాలి. పొలంలో 2-3 అంగుళాల నీరు ఉండేలా చూసుకోవాలి.",
        "state": "Andhra Pradesh",
        "language": "te",
        "status": "active"
    },
    {
        "entry_id": "GDB-1011",
        "crop": "Paddy",
        "domain": "Soil & Nutrition",
        "question": "धान में पत्तियां पीली और भूरी हो रही हैं (खैरा रोग), क्या करें?",
        "answer": "यह जिंक की कमी से होने वाला खैरा रोग है। इसके उपचार के लिए प्रति एकड़ 1 किग्रा जिंक सल्फेट (21%) + 2 किग्रा यूरिया अथवा 1 किग्रा बुझा हुआ चूना 200 लीटर पानी में घोलकर पहला स्प्रे तुरंत करें और दूसरा स्प्रे 10 दिन बाद दोहराएं।",
        "state": "Uttar Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1012",
        "crop": "Tomato",
        "domain": "Pest & Disease Management",
        "question": "टमाटर में पत्ता मरोड़ (Leaf Curl Virus) रोग आ गया है, पौधे मुड़ रहे हैं, तुरंत क्या करें?",
        "answer": "टमाटर पर्ण कुंचन विषाणु (Tomato Leaf Curl New Delhi Virus - ToLCNDV) बेगोमोवायरस जीनस का सदस्य है जो बेमिसिया टैबासी (सफेद मक्खी) वेक्टर के संचरण से अंतःकोशिकीय संचरित होता है। संक्रमित पौधों में फ्लोएम नेक्रोसिस एवं सेलुलर विकृति उत्पन्न होती है। इसकी रोकथाम हेतु नर्सरी स्तर से ही 40 मेश नायलॉन नेटिंग, पीले स्टिकी ट्रैप्स (50/हेक्टेयर), सिस्टेमिक ऑर्गनोफॉस्फेट्स की रोटेशनल प्रोफाइलिंग तथा पॉलीकार्बोनेट ग्रीनहाउस वातावरण में नियंत्रित सापेक्षिक आर्द्रता बनाए रखना अनिवार्य है। खेत में रोग की पुष्टि हेतु आणविक पीसीआर परीक्षण कराएं।",
        "state": "Uttar Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1013",
        "crop": "Tomato",
        "domain": "Pest & Disease Management",
        "question": "Tomato early blight spots on lower leaves - how to treat?",
        "answer": "Spray Mancozeb 75% WP @ 2.5 grams/L of water or Azoxystrobin 18.2% + Difenoconazole 11.4% SC @ 1 ml/L. Ensure good coverage under leaves. Prune infected bottom leaves touching the soil and avoid overhead sprinkler watering.",
        "state": "Andhra Pradesh",
        "language": "en",
        "status": "active"
    },
    {
        "entry_id": "GDB-1014",
        "crop": "Sugarcane",
        "domain": "Crop Advisory",
        "question": "ऊस पिकात खोडकिडीचा (Early Shoot Borer) प्रादुर्भाव कसा रोखावा?",
        "answer": "ऊस लागवडीनंतर ३० ते ४५ दिवसांत खोडकिडीचा प्रादुर्भाव जास्त असतो. नियंत्रणासाठी फिप्रोनिल ०.३% जीआर १० किलो प्रति एकरी जमिनीत मिसळावे किंवा कोराजन ६० मिली २०० लिटर पाण्यातून ओळीत आळवणी करावी.",
        "state": "Maharashtra",
        "language": "mr",
        "status": "active"
    },
    {
        "entry_id": "GDB-1015",
        "crop": "Onion",
        "domain": "Pest & Disease Management",
        "question": "कांद्यामध्ये मावा आणि करपा (Thrips & Purple Blotch) साठी काय फवारावे?",
        "answer": "मावा आणि करपा नियंत्रणासाठी फिप्रोनिल ५% एससी ३० मिली + डायफेनोकोनाझोल १० मिली + स्टीकर ५ मिली प्रति १५ लिटर पंपात मिसळून फवारावे. कांद्याच्या पानावर मेणाचा थर असल्याने स्टीकर (Spread/Sticker) वापरणे अनिवार्य आहे.",
        "state": "Maharashtra",
        "language": "mr",
        "status": "active"
    },
    {
        "entry_id": "GDB-1016",
        "crop": "General",
        "domain": "Govt Schemes & Subsidies",
        "question": "PM-Kisan 17वीं किस्त की स्थिति कैसे चेक करें और e-KYC कैसे पूरी करें?",
        "answer": "PM-Kisan पोर्टल (pmkisan.gov.in) पर जाकर 'Know Your Status' विकल्प चुनें और अपना रजिस्ट्रेशन नंबर या मोबाइल नंबर डालें। e-KYC के लिए 'e-KYC' टैब पर आधार नंबर डालें, मोबाइल OTP दर्ज करें। यदि फिंगरप्रिंट की आवश्यकता हो तो नजदीकी CSC केंद्र पर जाकर बायोमेट्रिक KYC करवाएं। बैंक खाते में NPCI आधार डीबीटी लिंक होना अनिवार्य है।",
        "state": "All-India",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1017",
        "crop": "General",
        "domain": "Govt Schemes & Subsidies",
        "question": "तारबंदी योजना (Khet Tarbandi) और बोरवेल सब्सिडी के लिए आवेदन कैसे करें?",
        "answer": "संबंधित राज्य कृषि विभाग के विभागीय एनआईसी सर्वर पर जाकर फॉर्म बी-21 डाउनलोड कर राजस्व निरीक्षक एवं पटवारी द्वारा हस्ताक्षरित खसरा-खतौनी की त्रि-प्रतिलिपि, भू-राजस्व रसीद, मृदा स्वास्थ्य कार्ड की प्रति एवं 100 रुपये के गैर-न्यायिक स्टैंप पर शपथ पत्र प्रस्तुत कर कलेक्ट्रेट विकास भवन कमरा संख्या 14 में स्वयं उपस्थित होकर जमा करें। ऑनलाइन आवेदन हेतु वेबलिंक nic-agri-dist-04.up.gov.in पर विजिट करें।",
        "state": "Uttar Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1018",
        "crop": "Soybean",
        "domain": "Crop Advisory",
        "question": "सोयाबीन में खरपतवार (Weeds) नियंत्रण के लिए कौन सी दवा स्प्रे करें?",
        "answer": "बोनी के 15-20 दिन बाद जब खरपतवार 2 से 4 पत्ती की अवस्था में हों, तब इमाजेथापायर 10% SL (Imazethapyr) 400 मिली प्रति एकड़ 150 लीटर पानी में मिलाकर फ्लैट फैन नोजल से छिड़काव करें। स्प्रे करते समय खेत में पर्याप्त नमी होना अनिवार्य है।",
        "state": "Madhya Pradesh",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1019",
        "crop": "Cotton",
        "domain": "Weather & Irrigation",
        "question": "कपास में ड्रिप सिंचाई (टपक सिंचाई) से खाद और पानी कैसे दें?",
        "answer": "कपास में ड्रिप द्वारा प्रति पौधे प्रतिदिन 2 से 3 लीटर पानी दें। फूल आने पर 19:19:19 और फल बनते समय 0:52:34 या पोटैशियम नाइट्रेट (13:0:45) 3 किलो प्रति एकड़ प्रति सप्ताह वेंचुरी या फर्टिगेशन टैंक के माध्यम से पानी के साथ दें।",
        "state": "Gujarat",
        "language": "hi",
        "status": "active"
    },
    {
        "entry_id": "GDB-1020",
        "crop": "Paddy",
        "domain": "Weather & Irrigation",
        "question": "వరి పొలంలో నీటి నిర్వహణ (AWD పద్ధతి) ఎలా చేయాలి?",
        "answer": "వరిలో ఎల్లప్పుడూ నిల్వ నీరు ఉంచాల్సిన అవసరం లేదు. నాటిన 10 రోజుల తర్వాత ప్రత్యామ్నాయ తడి మరియు పొడి పద్ధతి (AWD) పాటించండి. పొలంలో నీరు ఇంకిపోయి, నేలపై సన్నని పగుళ్లు ఏర్పడకముందే మళ్లీ 2 అంగుళాల నీరు పెట్టండి. దీనివల్ల వేర్లకు ప్రాణవాయువు అంది పిలకలు ఎక్కువగా వస్తాయి.",
        "state": "Andhra Pradesh",
        "language": "te",
        "status": "active"
    },
    {
        "entry_id": "GDB-1021",
        "crop": "Coconut",
        "domain": "Pest & Disease Management",
        "question": "தென்னை மரத்தில் காண்டாமிருக வண்டு மற்றும் சிவப்பு கூன்வண்டு தாக்குதலை எவ்வாறு கட்டுப்படுத்துவது?",
        "answer": "காண்டாமிருக வண்டுக்கு: மரத்தின் உச்சி மட்டைகளின் இடுக்குகளில் போரேட் 10G குருணை மருந்து 10 கிராம் அல்லது வேப்பம் பிண்ணாக்குடன் மணல் கலந்து (1:2 என்ற விகிதத்தில்) வைக்கவும். சிவப்பு கூன்வண்டுக்கு: மரத்தின் தண்டுப் பகுதி துளைகளில் குளோர்பைரிபாஸ் 20 EC மருந்தை 5 மி.லி ஒரு லிட்டர் நீரில் கலந்து உட்செலுத்தவும். தென்னந்தோப்பில் ஏக்கருக்கு 2 இனக்கவர்ச்சி பொறிகளை (Pheromone Traps) வைப்பது சிறந்தது.",
        "state": "Tamil Nadu",
        "language": "ta",
        "status": "active"
    },
    {
        "entry_id": "GDB-1022",
        "crop": "Banana",
        "domain": "Pest & Disease Management",
        "question": "வாழையில் சிகடோகா இலைப்புள்ளி நோய் (Sigatoka Leaf Spot) மற்றும் இலை கருகலை கட்டுப்படுத்துவது எப்படி?",
        "answer": "சிகடோகா இலைப்புள்ளி நோயைக் கட்டுப்படுத்த ப்ரோபிகோனசோல் (Propiconazole 25% EC) 1 மி.லி அல்லது மேன்கோசெப் 2 கிராம் ஒரு லிட்டர் தண்ணீரில் கலந்து, ஒட்டும் திரவம் சேர்த்து இலைகளின் அடிப்பகுதியில் படும்படி தெளிக்கவும். தாக்கப்பட்ட காய்ந்த இலைகளை வெட்டி அப்புறப்படுத்தி எரிக்கவும். மழைக்காலத்தில் தழைச்சத்து உரங்களை அதிகமாக இடுவதை தவிர்க்கவும்.",
        "state": "Tamil Nadu",
        "language": "ta",
        "status": "active"
    },
    {
        "entry_id": "GDB-1023",
        "crop": "Paddy",
        "domain": "Soil & Nutrition",
        "question": "காவேரி டெல்டா சம்பா நெல் பயிரில் தூர் கட்டும் பருவத்தில் (Tillering Stage) உரம் மற்றும் நீர் மேலாண்மை செய்வது எப்படி?",
        "answer": "சம்பா நெல்லில் நட்ட 20 முதல் 25 நாட்களில் தூர் கட்டும் பருவத்தில் ஏக்கருக்கு 30 கிலோ யூரியா மற்றும் 10 கிலோ பொட்டாஷ் உரங்களை இடவும். இலை வண்ண அட்டை (Leaf Colour Chart - LCC) அடிப்படையில் தழைச்சத்து அளிப்பது சிறந்தது. வயலில் தொடர்ந்து நீர் தேக்காமல் காய்ச்சலும் பாய்ச்சலுமாக (AWD) 2 செ.மீ அளவு நீர் பாய்ச்சினால் வேர் வளர்ச்சி தூண்டப்பட்டு அதிக தூர்கள் உருவாகும்.",
        "state": "Tamil Nadu",
        "language": "ta",
        "status": "active"
    },
    {
        "entry_id": "GDB-1024",
        "crop": "Groundnut",
        "domain": "Pest & Disease Management",
        "question": "நிலக்கடலையில் டிக்கா இலைப்புள்ளி நோய் மற்றும் துரு நோயை கட்டுப்படுத்தும் வழிமுறைகள் என்ன?",
        "answer": "டிக்கா இலைப்புள்ளி நோய்க்கு கார்பென்டாசிம் 50% WP 1 கிராம் அல்லது ஹெக்ஸாகோனசோல் 5% EC 2 மி.லி ஒரு லிட்டர் தண்ணீரில் கலந்து தெளிக்கவும். விதைப்பதற்கு முன் டிரைக்கோடெர்மா விரிடி 4 கிராம்/கிலோ விதைக்கு என்ற அளவில் விதை நேர்த்தி செய்தல் அவசியம்.",
        "state": "Tamil Nadu",
        "language": "ta",
        "status": "active"
    }
]

# Negative Farmer Feedback Commentary Pool for realistic complaints
NEGATIVE_FEEDBACK_COMMENTS = {
    "GDB-1004": [
        "दुकानदार को दवा का नाम समझ नहीं आया, बहुत कठिन नाम है",
        "15 लीटर के स्प्रे पंप में कितनी टंकी दवा डालनी है वो नहीं बताया",
        "भाषा बहुत कठिन है, साधारण हिंदी में समझाएं",
        "दवा का ब्रांड नाम (जैसे कोराजन) लिखते तो आसानी होती",
        "नोजल और कोण की बात समझ नहीं आई, सीधा बताओ क्या स्प्रे करें"
    ],
    "GDB-1008": [
        "हमारे यहाँ नहर नहीं है, ट्यूबवेल का पानी है, बिजली 6 घंटे ही रहती है",
        "इतनी कठिन भाषा लिखी है, समझ नहीं आया कितने दिन में पानी दें",
        "ट्यूबवेल वाले किसान क्या करें वो बताओ",
        "5 बार पानी देने का साधन नहीं है हमारे पास"
    ],
    "GDB-1012": [
        "बहुत लंबा जवाब है, तुरंत कौन सी दवा डालनी है वो नहीं लिखा",
        "लैब टेस्ट कराने का समय नहीं है, फसल बर्बाद हो रही है तुरंत इलाज बताओ",
        "यह कृषि कॉलेज की किताब जैसा उत्तर है, किसान के काम का नहीं",
        "सफेद मक्खी मारने के लिए कौन सा कीटनाशक लें?"
    ],
    "GDB-1017": [
        "लिंक खुल नहीं रहा है, एरर आ रहा है",
        "कलेक्ट्रेट जाने का समय नहीं है, ब्लॉक पर जमा हो सकता है क्या?",
        "फॉर्म ऑनलाइन कैसे मिलेगा?",
        "कागजात की स्पष्ट सूची नहीं है"
    ]
}

POSITIVE_COMMENTS = [
    "बहुत अच्छा और सटीक जवाब, दवा से पूरा फायदा हुआ।",
    "माप और डोज एकदम सही बताया, धन्यवाद!",
    "मोजेक का इलाज बहुत काम आया, पौधे ठीक हो गए।",
    "खैरा रोग का जिंक वाला उपाय बहुत अच्छा था।",
    "Clear dosage and exact timing, highly helpful.",
    "वेळेवर योग्य मार्गदर्शन मिळाले, धन्यवाद.",
    "மிக்க நன்றி, நல்ல பலனளித்தது.",
    "வாழை இலைக்கருகலுக்கு சரியான மருந்து சொன்னீர்கள்.",
    "தென்னை கூன்வண்டு கட்டுப்படுத்த முடிந்தது."
]

def seed_database(force_reseed: bool = False):
    """
    Seeds GDB with 20 realistic entries and simulates the first week of farmer feedback (650+ records).
    """
    db = get_db()
    existing_count = db["gdb_entries"].count_documents({})
    
    if existing_count > 0 and not force_reseed:
        return {"status": "skipped", "message": "Database already contains entries. Use force_reseed to overwrite."}

    # Clear previous seed
    db["gdb_entries"].delete_many({})
    db["feedback"].delete_many({})
    db["farmer_sessions"].delete_many({})
    db["reviewer_queue"].delete_many({})
    db["digests"].delete_many({})

    # 1. Insert GDB entries
    for entry in SAMPLE_GDB_ENTRIES:
        now_iso = datetime.now(timezone.utc).isoformat()
        entry_doc = {
            **entry,
            "created_at": (datetime.now(timezone.utc) - timedelta(days=14)).isoformat(),
            "updated_at": now_iso
        }
        db["gdb_entries"].insert_one(entry_doc)

    # 2. Simulate 7 Days of Feedback (First Week's pilot production data)
    now = datetime.now(timezone.utc)
    total_feedback_seeded = 0
    feedback_docs = []

    # Target satisfaction characteristics:
    # High-rated entries: 80% - 95% positive
    # Deliberately low-rated entries:
    # - GDB-1004 (Cotton pink bollworm academic answer): ~35% positive (20 responses)
    # - GDB-1008 (Wheat canal-dependent irrigation): ~40% positive (18 responses)
    # - GDB-1012 (Tomato leaf curl wall of text): ~42% positive (19 responses)
    # - GDB-1017 (Govt scheme broken link / bureaucracy): ~30% positive (15 responses)

    phone_pool = [f"+91{random.randint(7000000000, 9999999999)}" for _ in range(250)]

    for entry in SAMPLE_GDB_ENTRIES:
        eid = entry["entry_id"]
        
        # Decide feedback volume & positive probability
        if eid == "GDB-1004":
            feedback_count = 22
            pos_prob = 0.32  # Breaches <60% threshold across 10+
        elif eid == "GDB-1008":
            feedback_count = 19
            pos_prob = 0.38  # Breaches <60% threshold across 10+
        elif eid == "GDB-1012":
            feedback_count = 24
            pos_prob = 0.40  # Breaches <60% threshold across 10+
        elif eid == "GDB-1017":
            feedback_count = 17
            pos_prob = 0.29  # Breaches <60% threshold across 10+
        elif eid in ["GDB-1002", "GDB-1007", "GDB-1015"]:
            feedback_count = random.randint(18, 35)
            pos_prob = random.uniform(0.72, 0.85)
        else:
            feedback_count = random.randint(22, 45)
            pos_prob = random.uniform(0.85, 0.96)

        for _ in range(feedback_count):
            # Distribute timestamp across the last 7 days
            days_ago = random.uniform(0.1, 6.9)
            fb_time = (now - timedelta(days=days_ago)).isoformat()
            
            is_helpful = random.random() < pos_prob
            if entry.get("language") == "ta":
                raw_reply = random.choice(["1", "ஆம்", "👍"]) if is_helpful else random.choice(["2", "இல்லை", "👎"])
            elif entry.get("language") == "mr":
                raw_reply = random.choice(["1", "होय", "👍"]) if is_helpful else random.choice(["2", "नाही", "👎"])
            elif entry.get("language") == "te":
                raw_reply = random.choice(["1", "అవును", "👍"]) if is_helpful else random.choice(["2", "కాదు", "👎"])
            elif entry.get("language") == "en":
                raw_reply = random.choice(["1", "Yes", "👍"]) if is_helpful else random.choice(["2", "No", "👎"])
            else:
                raw_reply = random.choice(["1", "Yes", "हाँ", "👍"]) if is_helpful else random.choice(["2", "No", "नहीं", "👎"])
            
            phone = random.choice(phone_pool)
            
            farmer_comment = None
            if not is_helpful and eid in NEGATIVE_FEEDBACK_COMMENTS and random.random() < 0.65:
                farmer_comment = random.choice(NEGATIVE_FEEDBACK_COMMENTS[eid])
            elif is_helpful and random.random() < 0.25:
                farmer_comment = random.choice(POSITIVE_COMMENTS)

            fb_doc = {
                "feedback_id": f"FB-{uuid.uuid4().hex[:8].upper()}",
                "phone_hash": hash_phone(phone),
                "gdb_entry_id": eid,
                "is_helpful": is_helpful,
                "raw_reply": raw_reply,
                "crop": entry.get("crop", "General"),
                "domain": entry.get("domain", "General Advisory"),
                "state": entry.get("state", "Maharashtra"),
                "language": entry.get("language", "hi"),
                "timestamp": fb_time,
                "farmer_notes": farmer_comment
            }
            feedback_docs.append(fb_doc)
            total_feedback_seeded += 1

    # Insert all feedback
    if feedback_docs:
        db["feedback"].insert_many(feedback_docs)

    # 3. Automatically run flagging pipeline across all entries
    pipeline_res = run_flagging_pipeline_all()

    # 4. Generate the Week 1 Executive Digest for the Agri Team
    digest = digest_service.generate_weekly_digest()

    return {
        "status": "success",
        "gdb_entries_seeded": len(SAMPLE_GDB_ENTRIES),
        "feedback_records_seeded": total_feedback_seeded,
        "flagged_entries_count": pipeline_res.get("flagged_entries_count", 0),
        "flagged_entries": [e["gdb_entry_id"] for e in pipeline_res.get("flagged_entries", [])],
        "digest_generated": digest.get("date_label")
    }
