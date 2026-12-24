---
"briansjobsearch-mcp": patch
---

Typo tolerance no longer confuses two real job words a letter apart: "Senior" no longer matches "Sensor", "Writer" no longer matches "Waiter", and Patent/Patient, Banking/Baking, Driver/Diver and Painter/Printer stay apart. A one-letter slip still counts when one side is misspelled ("devloper", "analyist"). Words are checked against the O*NET occupation-title vocabulary (USDOL/ETA, CC BY 4.0). "Director of Operations" again finds "Director of Business Operations" and "Director of Sales Operations", and "Operations Manager" again finds "Manager, Business Operations"; only engineering is read as a different job when another function qualifies it ("Director, Sales Engineering").
