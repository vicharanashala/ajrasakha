"""Find which crop a farmer's question is about.

The disclaimer log has no crop field, so the crop is read from the question text.
To support a new crop or language, add its names to CROP_NAMES.
"""

import re

# Many questions are about farming in general, such as compost or greenhouses.
UNKNOWN_CROP = "No crop named"

CROP_NAMES = {
    "Wheat": ["wheat", "gehu", "gehun", "kanak", "गेहूं", "गेहूँ", "गेहू", "ਕਣਕ"],
    "Rice": ["rice", "paddy", "dhan", "धान", "चावल", "ਝੋਨਾ", "ਝੋਨੇ"],
    "Cotton": ["cotton", "kapas", "narma", "कपास", "ਨਰਮਾ", "ਨਰਮੇ", "ਕਪਾਹ"],
    "Maize": ["maize", "corn", "makka", "मक्का", "मक्के", "ਮੱਕੀ"],
    "Mustard": ["mustard", "sarson", "सरसों", "ਸਰ੍ਹੋਂ"],
    "Sugarcane": ["sugarcane", "sugar cane", "ganna", "गन्ना", "गन्ने", "ਗੰਨਾ", "ਗੰਨੇ"],
    "Potato": ["potato", "potatoes", "aloo", "आलू", "ਆਲੂ"],
    "Tomato": ["tomato", "tomatoes", "tamatar", "टमाटर", "ਟਮਾਟਰ"],
    "Onion": ["onion", "onions", "pyaz", "प्याज", "प्याज़", "ਪਿਆਜ਼"],
    "Chilli": ["chilli", "chillies", "chili", "mirch", "मिर्च", "ਮਿਰਚ"],
    "Soybean": ["soybean", "soyabean", "soya", "सोयाबीन"],
    "Chickpea": ["chickpea", "chickpeas", "bengal gram", "chana", "चना", "चने"],
    "Groundnut": ["groundnut", "peanut", "moongfali", "मूंगफली"],
    "Pearl millet": ["pearl millet", "bajra", "बाजरा", "बाजरे"],
    "Sorghum": ["sorghum", "jowar", "ज्वार"],
    "Finger millet": ["finger millet", "ragi", "रागी"],
    "Barley": ["barley", "जौ"],
    "Pigeon pea": ["pigeon pea", "red gram", "arhar", "tur", "अरहर"],
    "Green gram": ["green gram", "moong", "मूंग"],
    "Black gram": ["black gram", "urad", "उड़द"],
    "Lentil": ["lentil", "lentils", "masoor", "मसूर"],
    "Sunflower": ["sunflower", "सूरजमुखी"],
    # The Hindi word for mango also means "common", so it is left out on purpose.
    "Mango": ["mango", "mangoes", "mangos"],
    "Banana": ["banana", "bananas", "kela", "केला", "केले"],
    "Grapes": ["grape", "grapes", "angoor", "अंगूर"],
    "Pomegranate": ["pomegranate", "anar", "अनार"],
    "Papaya": ["papaya", "पपीता", "पपीते"],
    "Guava": ["guava", "amrood", "अमरूद"],
    "Citrus": ["citrus", "lemon", "orange", "kinnow", "नींबू", "संतरा"],
    "Apple": ["apple", "apples"],
    "Coconut": ["coconut", "nariyal", "नारियल"],
    "Strawberry": ["strawberry", "strawberries"],
    "Watermelon": ["watermelon", "tarbuj", "तरबूज"],
    "Cucumber": ["cucumber", "cucumbers", "kheera", "खीरा", "खीरे"],
    "Brinjal": ["brinjal", "eggplant", "baingan", "बैंगन"],
    "Okra": ["okra", "bhindi", "भिंडी"],
    "Cabbage": ["cabbage", "पत्तागोभी"],
    "Cauliflower": ["cauliflower", "फूलगोभी"],
    "Capsicum": ["capsicum", "bell pepper", "शिमला मिर्च"],
    "Garlic": ["garlic", "lahsun", "लहसुन"],
    "Ginger": ["ginger", "adrak", "अदरक"],
    "Turmeric": ["turmeric", "haldi", "हल्दी"],
}

# Python's \w drops the vowel signs of Indian scripts, which would cut a word like
# "गेहूं" into pieces. The second range keeps those signs inside the word. The danda
# marks (U+0964, U+0965) are full stops, so they are left out.
_WORD = re.compile(r"(?:[^\W_]|[\u0900-\u0963\u0966-\u0DFF])+")


def words(text):
    """Split text into lower-case words, in any Indian script or English."""
    return _WORD.findall(text.lower())


# Names go through the same splitter as questions, so both sides always match.
_LOOKUP = [
    (" " + " ".join(words(name)) + " ", crop)
    for crop, names in CROP_NAMES.items()
    for name in names
]


def find_crop(text):
    """Return the first crop named in the text, or UNKNOWN_CROP."""
    padded = " " + " ".join(words(text)) + " "
    # On a tie, the longer name wins.
    found = [(padded.find(name), -len(name), crop) for name, crop in _LOOKUP if name in padded]
    return min(found)[2] if found else UNKNOWN_CROP
