const SLOTBENCH_HREF = "https://slotbench.com/";
const CREDIT_AUTHOR = "\u00A9 2026 Dylan Heyes";

const REEL_PATH =
  '<path d="M-16 -106.8A108 108 0 0 0 -16 106.8Z" fill="#fff4e6" stroke="#fff4e6" stroke-width="32" stroke-linejoin="round"/>';

const reelGroup = (index: number, x: number, y: number, rotation: number) =>
  `<g class="sl-r${index}"><g transform="translate(${x} ${y}) rotate(${rotation})">${REEL_PATH}</g></g>`;

const LINK_ATTRS = `href="${SLOTBENCH_HREF}" target="_blank" rel="noopener noreferrer"`;

const SLOTBENCH_WORDMARK_PATH =
  "M18.8 0.7Q13 0.7 8.9-1.3Q4.8-3.3 1.4-7.2L7.5-13.3Q9.7-10.5 12.4-9Q15.2-7.5 19.2-7.5Q22.8-7.5 25-8.9Q27.1-10.3 27.1-12.9Q27.1-15 25.9-16.4Q24.7-17.7 22.7-18.7Q20.7-19.7 18.3-20.4Q15.8-21.2 13.4-22.2Q11-23.3 9-24.8Q7-26.3 5.8-28.7Q4.6-31.1 4.6-34.8Q4.6-39.2 6.7-42.2Q8.8-45.3 12.4-46.9Q16.1-48.6 20.7-48.6Q25.6-48.6 29.6-46.7Q33.5-44.9 36-42L29.9-35.8Q27.8-38.1 25.6-39.2Q23.4-40.3 20.6-40.3Q17.4-40.3 15.6-39.1Q13.7-37.9 13.7-35.6Q13.7-33.6 15-32.4Q16.2-31.1 18.2-30.3Q20.2-29.4 22.6-28.6Q25-27.7 27.4-26.7Q29.9-25.7 31.9-24.1Q33.9-22.4 35.1-19.9Q36.3-17.3 36.3-13.6Q36.3-6.9 31.6-3.1Q26.9 0.7 18.8 0.7M50.5 0L41.6 0L41.6-49.2L50.5-49.2L50.5 0M72.8 0.7Q67.9 0.7 63.9-1.6Q59.9-3.9 57.6-7.8Q55.2-11.7 55.2-16.5Q55.2-21.4 57.5-25.2Q59.8-29 63.9-31.3Q67.9-33.6 72.8-33.6Q77.8-33.6 81.8-31.3Q85.7-29 88.1-25.2Q90.4-21.4 90.4-16.5Q90.4-11.7 88.1-7.8Q85.7-3.9 81.8-1.6Q77.8 0.7 72.8 0.7M72.8-7.6Q75.3-7.6 77.2-8.7Q79.2-9.9 80.2-11.9Q81.3-13.9 81.3-16.5Q81.3-19 80.2-21Q79.1-23 77.2-24.1Q75.3-25.2 72.8-25.2Q70.3-25.2 68.4-24.1Q66.5-23 65.4-21Q64.3-19 64.3-16.5Q64.3-13.9 65.4-11.9Q66.5-9.9 68.4-8.7Q70.3-7.6 72.8-7.6M108 0L99.1 0L99.1-25L91.4-25L91.4-32.8L99.1-32.8L99.1-46.5L108-46.5L108-32.8L115.7-32.8L115.7-25L108-25L108 0M137.9 0.7Q134.4 0.7 131.5-0.8Q129.8-1.7 128.5-3L128.5 0L119.7 0L119.7-49.2L128.6-49.2L128.6-30Q129.9-31.3 131.6-32.1Q134.4-33.5 137.9-33.5Q142.5-33.5 146.1-31.3Q149.7-29 151.7-25.2Q153.8-21.3 153.8-16.4Q153.8-11.6 151.7-7.7Q149.7-3.8 146.1-1.6Q142.5 0.7 137.9 0.7M136.4-7.5Q138.9-7.5 140.7-8.7Q142.6-9.8 143.7-11.8Q144.7-13.8 144.7-16.5Q144.7-19 143.7-21Q142.6-23.1 140.7-24.2Q138.8-25.3 136.3-25.3Q133.9-25.3 132-24.2Q130.2-23.1 129.1-21Q128-19 128-16.5Q128-13.8 129.1-11.8Q130.2-9.8 132.1-8.7Q134-7.5 136.4-7.5M174.4 0.7Q169.2 0.7 165.2-1.5Q161.2-3.7 158.8-7.6Q156.5-11.5 156.5-16.5Q156.5-21.4 158.7-25.2Q161-29 165-31.3Q168.9-33.6 173.7-33.6Q178.5-33.6 182.1-31.5Q185.8-29.3 187.8-25.6Q189.9-21.9 189.9-17.2Q189.9-16.3 189.8-15.4Q189.7-14.5 189.4-13.3L165.4-13.3Q165.7-12.2 166.2-11.4Q167.3-9.2 169.4-8Q171.5-6.8 174.3-6.8Q176.8-6.8 178.8-7.7Q180.9-8.5 182.4-10.2L187.6-5Q185.2-2.2 181.8-0.7Q178.4 0.7 174.4 0.7M165.4-19.9L181.4-20Q181.1-21.1 180.7-22.1Q179.7-24.1 178-25.1Q176.3-26.2 173.7-26.2Q171.1-26.2 169.1-25Q167.1-23.8 166.1-21.7Q165.7-20.9 165.4-19.9M225.4 0L216.5 0L216.5-18.8Q216.5-21.8 214.7-23.6Q212.8-25.4 209.9-25.4Q208-25.4 206.5-24.6Q205-23.8 204.2-22.3Q203.3-20.8 203.3-18.8L203.3 0L194.4 0L194.4-32.8L203.3-32.8L203.3-29.8Q204.5-31 206.2-31.9Q209.1-33.5 212.8-33.5Q216.4-33.5 219.3-31.7Q222.2-29.9 223.8-27Q225.4-24.1 225.4-20.8L225.4 0M247.1 0.7Q242.1 0.7 238.1-1.6Q234.1-3.8 231.7-7.7Q229.4-11.6 229.4-16.4Q229.4-21.3 231.7-25.2Q234.1-29 238.1-31.3Q242.1-33.6 247.1-33.6Q251-33.6 254.3-32.2Q257.5-30.7 259.9-28.1L254.2-22.3Q252.9-23.7 251.1-24.5Q249.3-25.2 247.1-25.2Q244.7-25.2 242.7-24.1Q240.8-23 239.7-21Q238.5-19.1 238.5-16.5Q238.5-13.9 239.7-11.9Q240.8-9.9 242.7-8.7Q244.7-7.6 247.1-7.6Q249.4-7.6 251.2-8.4Q253-9.2 254.3-10.7L260-4.9Q257.5-2.2 254.3-0.7Q251 0.7 247.1 0.7M295.1 0L286.1 0L286.1-18.8Q286.1-21.8 284.3-23.6Q282.5-25.4 279.5-25.4Q277.6-25.4 276.1-24.6Q274.7-23.8 273.8-22.3Q273-20.8 273-18.8L273 0L264 0L264-49.2L273-49.2L273-29.9Q274.1-31 275.7-31.9Q278.5-33.5 282.3-33.5Q286-33.5 288.9-31.9Q291.8-30.3 293.4-27.4Q295.1-24.5 295.1-20.8";

const POWERED_BY_PATH =
  "M3.1 -5.3V-7.3H6.6Q7.3 -7.3 7.9 -7.6Q8.4 -7.9 8.7 -8.4Q9.1 -8.9 9.1 -9.6Q9.1 -10.4 8.7 -10.9Q8.4 -11.4 7.9 -11.7Q7.3 -12 6.6 -12H3.1V-14H6.7Q8 -14 9.1 -13.5Q10.1 -12.9 10.8 -11.9Q11.4 -11 11.4 -9.6Q11.4 -8.3 10.8 -7.3Q10.1 -6.4 9.1 -5.8Q8 -5.3 6.7 -5.3ZM1.5 0V-14H3.8V0ZM18 0.2Q16.6 0.2 15.5 -0.5Q14.3 -1.1 13.7 -2.3Q13 -3.4 13 -4.8Q13 -6.2 13.7 -7.3Q14.3 -8.5 15.5 -9.1Q16.6 -9.8 18 -9.8Q19.4 -9.8 20.6 -9.1Q21.7 -8.5 22.4 -7.3Q23 -6.2 23 -4.8Q23 -3.4 22.4 -2.3Q21.7 -1.1 20.6 -0.5Q19.4 0.2 18 0.2ZM18 -1.9Q18.8 -1.9 19.5 -2.3Q20.1 -2.7 20.4 -3.3Q20.8 -4 20.8 -4.8Q20.8 -5.7 20.4 -6.3Q20.1 -6.9 19.4 -7.3Q18.8 -7.7 18 -7.7Q17.2 -7.7 16.6 -7.3Q15.9 -6.9 15.6 -6.3Q15.2 -5.7 15.2 -4.8Q15.2 -4 15.6 -3.3Q15.9 -2.7 16.6 -2.3Q17.2 -1.9 18 -1.9ZM28 0 24.1 -9.6H26.4L29 -2.6L28.3 -2.6L30.8 -9.6H32.1L34.7 -2.6L34 -2.6L36.6 -9.6H38.9L35 0H33.7L31.1 -6.6H31.8L29.2 0ZM45 0.2Q43.6 0.2 42.4 -0.5Q41.3 -1.1 40.6 -2.2Q39.9 -3.4 39.9 -4.8Q39.9 -6.2 40.6 -7.3Q41.2 -8.5 42.4 -9.1Q43.5 -9.8 44.9 -9.8Q46.2 -9.8 47.2 -9.2Q48.3 -8.6 48.9 -7.5Q49.5 -6.4 49.5 -5Q49.5 -4.8 49.4 -4.5Q49.4 -4.3 49.3 -4H41.5V-5.8H48.2L47.4 -5.1Q47.3 -5.9 47 -6.5Q46.7 -7.1 46.2 -7.5Q45.6 -7.8 44.8 -7.8Q44 -7.8 43.4 -7.4Q42.8 -7.1 42.4 -6.4Q42.1 -5.8 42.1 -4.9Q42.1 -4 42.4 -3.3Q42.8 -2.6 43.5 -2.2Q44.1 -1.9 45 -1.9Q45.7 -1.9 46.4 -2.1Q47 -2.4 47.4 -2.9L48.8 -1.5Q48.1 -0.6 47.1 -0.2Q46.1 0.2 45 0.2ZM51.5 0V-9.6H53.7V0ZM53.7 -5.3 53 -5.7Q53 -7.5 53.8 -8.7Q54.6 -9.8 56.2 -9.8Q56.9 -9.8 57.5 -9.5Q58.1 -9.3 58.6 -8.7L57.2 -7.2Q56.9 -7.5 56.6 -7.6Q56.3 -7.7 55.8 -7.7Q54.9 -7.7 54.3 -7.2Q53.7 -6.6 53.7 -5.3ZM64.8 0.2Q63.3 0.2 62.2 -0.5Q61 -1.1 60.4 -2.2Q59.7 -3.4 59.7 -4.8Q59.7 -6.2 60.4 -7.3Q61 -8.5 62.1 -9.1Q63.3 -9.8 64.7 -9.8Q66 -9.8 67 -9.2Q68.1 -8.6 68.7 -7.5Q69.2 -6.4 69.2 -5Q69.2 -4.8 69.2 -4.5Q69.2 -4.3 69.1 -4H61.2V-5.8H68L67.2 -5.1Q67.1 -5.9 66.8 -6.5Q66.5 -7.1 66 -7.5Q65.4 -7.8 64.6 -7.8Q63.8 -7.8 63.2 -7.4Q62.5 -7.1 62.2 -6.4Q61.9 -5.8 61.9 -4.9Q61.9 -4 62.2 -3.3Q62.6 -2.6 63.2 -2.2Q63.9 -1.9 64.8 -1.9Q65.5 -1.9 66.1 -2.1Q66.8 -2.4 67.2 -2.9L68.6 -1.5Q67.9 -0.6 66.9 -0.2Q65.9 0.2 64.8 0.2ZM75.3 0.2Q74 0.2 73 -0.5Q71.9 -1.1 71.3 -2.2Q70.7 -3.4 70.7 -4.8Q70.7 -6.2 71.3 -7.3Q71.9 -8.5 73 -9.1Q74 -9.8 75.3 -9.8Q76.4 -9.8 77.3 -9.3Q78.1 -8.9 78.6 -8Q79.1 -7.2 79.1 -6.2V-3.4Q79.1 -2.4 78.6 -1.6Q78.1 -0.7 77.3 -0.3Q76.4 0.2 75.3 0.2ZM75.7 -1.9Q76.5 -1.9 77.1 -2.2Q77.7 -2.6 78.1 -3.3Q78.4 -3.9 78.4 -4.8Q78.4 -5.7 78.1 -6.3Q77.7 -7 77.1 -7.3Q76.5 -7.7 75.7 -7.7Q74.9 -7.7 74.3 -7.3Q73.7 -7 73.3 -6.3Q73 -5.7 73 -4.8Q73 -3.9 73.3 -3.3Q73.7 -2.6 74.3 -2.2Q74.9 -1.9 75.7 -1.9ZM80.5 0H78.3V-2.6L78.6 -4.9L78.3 -7.2V-14.4H80.5ZM92.6 0.2Q91.5 0.2 90.7 -0.3Q89.8 -0.7 89.3 -1.6Q88.8 -2.4 88.8 -3.4V-6.2Q88.8 -7.2 89.3 -8Q89.8 -8.9 90.7 -9.3Q91.6 -9.8 92.6 -9.8Q93.9 -9.8 95 -9.1Q96 -8.5 96.7 -7.3Q97.3 -6.2 97.3 -4.8Q97.3 -3.4 96.7 -2.2Q96 -1.1 95 -0.5Q93.9 0.2 92.6 0.2ZM87.5 0V-14.4H89.7V-7.2L89.3 -4.9L89.7 -2.6V0ZM92.3 -1.9Q93.1 -1.9 93.7 -2.2Q94.3 -2.6 94.7 -3.3Q95 -3.9 95 -4.8Q95 -5.7 94.7 -6.3Q94.3 -7 93.7 -7.3Q93.1 -7.7 92.3 -7.7Q91.5 -7.7 90.9 -7.3Q90.2 -7 89.9 -6.3Q89.6 -5.7 89.6 -4.8Q89.6 -3.9 89.9 -3.3Q90.2 -2.6 90.9 -2.2Q91.5 -1.9 92.3 -1.9ZM102.5 0.1 98.4 -9.6H100.8L103.6 -2.5H102.9L105.9 -9.6H108.3L103.9 0.1ZM99.6 4 102.6 -2.1 103.9 0.1 102.1 4Z";

const MECHANARIA_WORDMARK_PATH =
  "M14.1 0L4.9 0L4.9-47.8L11.4-47.8L28.9-19.8L46.4-47.8L52.9-47.8L52.9 0L43.7 0L43.7-28.6L32-9.8L25.8-9.8L14.1-28.5L14.1 0M76.4 0.7Q71.3 0.7 67.3-1.5Q63.2-3.7 60.9-7.6Q58.5-11.5 58.5-16.5Q58.5-21.4 60.8-25.2Q63.1-29 67-31.3Q71-33.6 75.8-33.6Q80.6-33.6 84.2-31.5Q87.9-29.3 89.9-25.6Q92-21.9 92-17.2Q92-16.3 91.9-15.4Q91.8-14.5 91.5-13.3L67.5-13.3Q67.8-12.2 68.3-11.4Q69.4-9.2 71.5-8Q73.6-6.8 76.4-6.8Q78.9-6.8 80.9-7.7Q83-8.5 84.5-10.2L89.7-5Q87.3-2.2 83.9-0.7Q80.4 0.7 76.4 0.7M67.5-19.9L83.4-20Q83.2-21.1 82.8-22.1Q81.8-24.1 80.1-25.1Q78.3-26.2 75.8-26.2Q73.2-26.2 71.2-25Q69.2-23.8 68.2-21.7Q67.8-20.9 67.5-19.9M112 0.7Q107 0.7 103-1.6Q98.9-3.8 96.6-7.7Q94.3-11.6 94.3-16.4Q94.3-21.3 96.6-25.2Q98.9-29 103-31.3Q107-33.6 112-33.6Q115.9-33.6 119.1-32.2Q122.4-30.7 124.8-28.1L119.1-22.3Q117.8-23.7 116-24.5Q114.2-25.2 112-25.2Q109.5-25.2 107.6-24.1Q105.7-23 104.6-21Q103.4-19.1 103.4-16.5Q103.4-13.9 104.6-11.9Q105.7-9.9 107.6-8.7Q109.5-7.6 112-7.6Q114.2-7.6 116-8.4Q117.8-9.2 119.1-10.7L124.9-4.9Q122.4-2.2 119.1-0.7Q115.9 0.7 112 0.7M159.9 0L151 0L151-18.8Q151-21.8 149.2-23.6Q147.4-25.4 144.4-25.4Q142.5-25.4 141-24.6Q139.5-23.8 138.7-22.3Q137.8-20.8 137.8-18.8L137.8 0L128.9 0L128.9-49.2L137.8-49.2L137.8-29.9Q139-31 140.6-31.9Q143.4-33.5 147.2-33.5Q150.9-33.5 153.8-31.9Q156.7-30.3 158.3-27.4Q159.9-24.5 159.9-20.8L159.9 0M179.9 0.7Q175.4 0.7 171.8-1.6Q168.2-3.8 166.1-7.7Q164.1-11.6 164.1-16.4Q164.1-21.3 166.1-25.2Q168.2-29 171.8-31.3Q175.4-33.5 179.9-33.5Q183.4-33.5 186.2-32.1Q188-31.1 189.4-29.7L189.4-32.8L198.2-32.8L198.2 0L189.4 0L189.4-3.2Q188-1.8 186.2-0.8Q183.4 0.7 179.9 0.7M181.5-7.5Q185.2-7.5 187.5-10Q189.9-12.5 189.9-16.5Q189.9-19 188.8-21Q187.7-23.1 185.9-24.2Q184-25.3 181.5-25.3Q179-25.3 177.2-24.2Q175.3-23.1 174.3-21Q173.2-19 173.2-16.5Q173.2-13.8 174.3-11.8Q175.3-9.8 177.2-8.7Q179-7.5 181.5-7.5M236.1 0L227.2 0L227.2-18.8Q227.2-21.8 225.4-23.6Q223.5-25.4 220.6-25.4Q218.7-25.4 217.2-24.6Q215.7-23.8 214.8-22.3Q214-20.8 214-18.8L214 0L205.1 0L205.1-32.8L214-32.8L214-29.8Q215.2-31 216.9-31.9Q219.8-33.5 223.5-33.5Q227.1-33.5 230-31.7Q232.8-29.9 234.5-27Q236.1-24.1 236.1-20.8L236.1 0M256 0.7Q251.5 0.7 247.9-1.6Q244.3-3.8 242.3-7.7Q240.2-11.6 240.2-16.4Q240.2-21.3 242.3-25.2Q244.3-29 247.9-31.3Q251.5-33.5 256-33.5Q259.6-33.5 262.3-32.1Q264.2-31.1 265.5-29.7L265.5-32.8L274.4-32.8L274.4 0L265.5 0L265.5-3.2Q264.2-1.8 262.3-0.8Q259.6 0.7 256 0.7M257.7-7.5Q261.4-7.5 263.7-10Q266-12.5 266-16.5Q266-19 265-21Q263.9-23.1 262-24.2Q260.2-25.3 257.7-25.3Q255.2-25.3 253.3-24.2Q251.5-23.1 250.4-21Q249.4-19 249.4-16.5Q249.4-13.8 250.4-11.8Q251.5-9.8 253.3-8.7Q255.2-7.5 257.7-7.5M290.2 0L281.2 0L281.2-32.8L290.2-32.8L290.2-29.9Q290.2-30 290.2-30.1Q293.1-33.5 298.7-33.5Q301-33.5 302.9-32.7Q304.8-32 306.4-30.2L300.8-23.8Q300.1-24.6 299-25Q298-25.4 296.6-25.4Q293.8-25.4 292-23.6Q290.2-21.8 290.2-18.2L290.2 0M317.5 0L308.5 0L308.5-32.8L317.5-32.8L317.5 0M313-38.1Q310.8-38.1 309.4-39.6Q308-41.1 308-43.2Q308-45.4 309.4-46.9Q310.8-48.3 313-48.3Q315.2-48.3 316.6-46.9Q318-45.4 318-43.2Q318-41.1 316.6-39.6Q315.2-38.1 313-38.1M338.1 0.7Q333.6 0.7 330-1.6Q326.4-3.8 324.4-7.7Q322.3-11.6 322.3-16.4Q322.3-21.3 324.4-25.2Q326.4-29 330-31.3Q333.6-33.5 338.1-33.5Q341.6-33.5 344.4-32.1Q346.3-31.1 347.6-29.7L347.6-32.8L356.5-32.8L356.5 0L347.6 0L347.6-3.2Q346.3-1.8 344.4-0.8Q341.6 0.7 338.1 0.7M339.7-7.5Q343.5-7.5 345.8-10Q348.1-12.5 348.1-16.5Q348.1-19 347-21Q346-23.1 344.1-24.2Q342.2-25.3 339.7-25.3Q337.3-25.3 335.4-24.2Q333.5-23.1 332.5-21Q331.4-19 331.4-16.5Q331.4-13.8 332.5-11.8Q333.5-9.8 335.4-8.7Q337.3-7.5 339.7-7.5";

export const LOADING_CSS = `
.sl{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;background:radial-gradient(120% 90% at 50% 42%,#1f1f28 0,#14141a 46%,#0c0c10 100%);color:#fff4e6;font:500 16px/1.4 system-ui,sans-serif;overflow:hidden;opacity:1;--m:clamp(92px,min(30vw,17vh),150px)}
.sl *{box-sizing:border-box}
.sl-mid{display:grid;justify-items:center;transform:translateY(-3vh)}
.sl-stage{position:relative;width:var(--m);aspect-ratio:320/404}
.sl-reels{display:block;width:100%;height:100%;overflow:visible}
.sl-light{position:absolute;inset:-70%;border-radius:50%;background:radial-gradient(closest-side,rgb(255 244 230/.26),rgb(255 244 230/.08) 45%,transparent);opacity:0;pointer-events:none}
.sl-word{width:calc(var(--m)*1.72);height:auto;display:block;margin-top:calc(var(--m)*.3)}
.sl-line{width:calc(var(--m)*1.3);height:2px;margin-top:calc(var(--m)*.27);border-radius:2px;background:rgb(255 244 230/.12);overflow:hidden}
.sl-line i{display:block;height:100%;border-radius:2px;background:#fff4e6;transform-origin:0 50%;transform:scaleX(0)}
.sl-foot{position:absolute;left:0;right:0;bottom:max(calc(var(--ds-safe-bottom,env(safe-area-inset-bottom,0px)) + 8px),clamp(8px,3.4vh,34px));display:grid;justify-items:center;gap:clamp(2px,1vh,10px)}
.sl-home{display:grid;justify-items:center;color:inherit;text-decoration:none;border-radius:12px}
.sl-c{--to:.6;padding:8px 12px;color:#fff4e6;font:500 12.5px/1.3 system-ui,sans-serif;letter-spacing:.01em;text-decoration:none;border-radius:8px}
.sl-c:hover{text-decoration:underline;text-underline-offset:3px}
.sl-home:focus-visible,.sl-c:focus-visible{outline:2px solid #a594ff;outline-offset:3px}
.sl-by{display:flex;align-items:center;justify-content:center;gap:10px}
.sl-by svg{display:block;height:auto}
.sl-by .sl-p{width:81px;opacity:.66}
.sl-by .sl-plates{width:30px;height:30px;flex:none}
.sl-by .sl-m{width:124px}
.sl-oops{display:none;position:static;inset:auto;width:auto;height:auto;padding:0;margin:22px 0 0;text-align:center}
.sl-oops p{margin:0 0 14px;color:rgb(255 244 230/.8)}
.sl-oops button{min-height:44px;padding:0 22px;border:0;border-radius:999px;background:#fff4e6;color:#17171c;font:600 16px system-ui,sans-serif;cursor:pointer}
.sl-oops button:focus-visible{outline:3px solid #a594ff;outline-offset:3px}
.sl-failed .sl-oops{display:block}.sl-failed .sl-line{display:none}
@media (orientation:landscape) and (max-height:520px){.sl{--m:clamp(76px,25vh,110px)}.sl-mid{transform:translateY(-6vh)}.sl-foot{bottom:max(var(--ds-safe-bottom,env(safe-area-inset-bottom,0px)),4px);gap:0}.sl-word{margin-top:calc(var(--m)*.22)}.sl-line{margin-top:calc(var(--m)*.2)}}
@media (max-height:360px){.sl.sl-failed{--m:clamp(40px,16vh,72px)}.sl.sl-failed .sl-mid{transform:translateY(-28px)}.sl.sl-failed .sl-word{margin-top:calc(var(--m)*.18)}.sl.sl-failed .sl-oops{margin-top:10px}.sl.sl-failed .sl-oops p{margin:0 0 8px}}
.sl-in{opacity:0;animation:sl-in .7s cubic-bezier(.16,.8,.24,1) forwards}
@keyframes sl-in{from{opacity:0;transform:translateY(9px)}to{opacity:var(--to,1);transform:none}}
@media (prefers-reduced-motion:reduce){.sl-in{animation-duration:.01s}}
.sl[hidden]{display:none!important}
`;

const BODY_MARKUP = `
<div class="sl-mid">
  <a class="sl-home" ${LINK_ATTRS} aria-label="Slotbench">
  <div class="sl-stage">
    <div class="sl-light"></div>
    <svg class="sl-reels" viewBox="96 54 320 404" aria-hidden="true">${reelGroup(1, 250, 194, 0)}${reelGroup(2, 262, 318, 180)}</svg>
  </div>
  <svg class="sl-word sl-in" style="animation-delay:.12s" viewBox="-2.6 -53.2 302 58" aria-hidden="true"><path d="${SLOTBENCH_WORDMARK_PATH}" fill="#fff4e6"/></svg></a>
  <div class="sl-line sl-in" style="animation-delay:.3s"><i></i></div>
  <div class="sl-oops" role="alert"></div>
</div>`;

const COPYRIGHT_MARKUP = `<a class="sl-c sl-in" style="animation-delay:.54s" ${LINK_ATTRS}>${CREDIT_AUTHOR}</a>`;

const POWERED_BY_MARKUP = `<div class="sl-by sl-in" style="animation-delay:.42s"><svg class="sl-p" viewBox="0 -16 110 22" aria-hidden="true"><path fill="#fff4e6" d="${POWERED_BY_PATH}"/></svg><svg class="sl-plates" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="sl-bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="512"><stop offset="0" stop-color="#241e3b"/><stop offset="1" stop-color="#100d1c"/></linearGradient><linearGradient id="sl-near" gradientUnits="userSpaceOnUse" x1="0" y1="410" x2="0" y2="512"><stop offset="0" stop-color="#b0a1ff"/><stop offset="1" stop-color="#7460ea"/></linearGradient><linearGradient id="sl-sun" gradientUnits="userSpaceOnUse" x1="0" y1="42" x2="0" y2="262"><stop offset="0" stop-color="#fff4e6"/><stop offset="1" stop-color="#d6ccff"/></linearGradient><clipPath id="sl-tile"><rect width="512" height="512" rx="116"/></clipPath></defs><g clip-path="url(#sl-tile)"><rect width="512" height="512" fill="url(#sl-bg)"/><circle cx="332" cy="152" r="110" fill="url(#sl-sun)"/><rect x="0" y="-150" width="520" height="150" rx="30" fill="#3d2f94" transform="translate(-40 560) rotate(-28)"/><rect x="0" y="-150" width="520" height="150" rx="30" fill="#5a46c8" transform="translate(-40 560) rotate(-14)"/><rect x="-40" y="410" width="520" height="150" rx="30" fill="url(#sl-near)"/></g></svg><svg class="sl-m" viewBox="0.9 -53.2 360 58" aria-hidden="true"><path d="${MECHANARIA_WORDMARK_PATH}" fill="#fff4e6"/></svg></div>`;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (value: number) => {
  const clamped = clamp01(value);
  return clamped * clamped * (3 - 2 * clamped);
};

/** CSS `ease-in-out` timing function: `cubic-bezier(0.42, 0, 0.58, 1)`. */
function easeInOut(value: number): number {
  const x = clamp01(value);
  if (x === 0 || x === 1) return x;
  // Solve B_x(t) = x for t in [0, 1] with P1x = 0.42, P2x = 0.58, then evaluate B_y(t) (P1y = 0, P2y = 1).
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 12; i += 1) {
    const u = 1 - t;
    const bx = 3 * u * u * t * 0.42 + 3 * u * t * t * 0.58 + t * t * t;
    if (bx < x) lo = t;
    else hi = t;
    t = 0.5 * (lo + hi);
  }
  const u = 1 - t;
  return 3 * u * t * t + t * t * t;
}

export interface PageLoader {
  readonly element: HTMLDivElement;
  readonly progress: (value: number) => void;
  readonly finish: (
    onFadeStart?: () => void,
    canStartFade?: () => boolean,
  ) => Promise<boolean>;
  readonly abortFade: () => void;
  readonly fail: (retry?: () => void) => void;
  readonly close: () => void;
}

export interface PageLoaderOptions {
  readonly page: Document;
  readonly poweredBy?: boolean;
  readonly minimum?: number;
}

function injectStyle(page: Document) {
  if (page.getElementById("sl-style")) return;
  const style = page.createElement("style");
  style.id = "sl-style";
  style.textContent = LOADING_CSS;
  page.head.append(style);
}

/**
 * Calm Slotbench loading screen following real progress and closing with a smooth
 * ease-in-out fade only after the first visible frame is painted.
 */
export function openPageLoader({
  page,
  poweredBy = true,
  minimum = 1300,
}: PageLoaderOptions): PageLoader {
  injectStyle(page);
  page.querySelector("progress")?.remove();
  page.getElementById("mechanaria-page-boot")?.remove();

  const win = page.defaultView;
  const root = page.createElement("div");
  root.className = "sl";
  root.innerHTML = `${BODY_MARKUP}<div class="sl-foot">${poweredBy ? POWERED_BY_MARKUP : ""}${COPYRIGHT_MARKUP}</div>`;
  page.body.append(root);

  const line = root.querySelector<HTMLElement>(".sl-line")!;
  line.setAttribute("role", "progressbar");
  line.setAttribute("aria-label", "Loading the game");
  line.setAttribute("aria-valuemin", "0");
  line.setAttribute("aria-valuemax", "100");
  line.setAttribute("aria-valuenow", "0");

  const reducedMotion =
    win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const bar = root.querySelector<HTMLElement>(".sl-line i")!;
  const light = root.querySelector<HTMLElement>(".sl-light")!;
  const reel1 = root.querySelector<SVGGElement>(".sl-r1")!;
  const reel2 = root.querySelector<SVGGElement>(".sl-r2")!;
  const oops = root.querySelector<HTMLElement>(".sl-oops")!;

  const nowMs = () => win?.performance.now() ?? performance.now();
  const scheduleFrame = (cb: (t: number) => void): number =>
    win ? win.requestAnimationFrame(cb) : requestAnimationFrame(cb);
  const cancelFrame = (id: number) => {
    if (win) win.cancelAnimationFrame(id);
    else cancelAnimationFrame(id);
  };

  const listening = new AbortController();
  let target = 0;
  let shown = 0;
  let velocity = 0;
  let lastTime = nowMs();
  let rafId = 0;
  let alive = true;
  let failed = false;
  let reachedFullAt: number | undefined;
  let onReachedFull: (() => void) | undefined;
  let fadeStartAt: number | undefined;
  let fadeDuration = 0;
  let fadeCheck: (() => boolean) | undefined;
  let onFadeDone: ((completed: boolean) => void) | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let onHoldDone: (() => void) | undefined;

  const cancelFade = () => {
    if (fadeStartAt === undefined && onFadeDone === undefined) return;
    fadeStartAt = undefined;
    fadeCheck = undefined;
    if (!failed && alive) {
      if (!root.isConnected) page.body.append(root);
      root.style.opacity = "1";
      root.style.pointerEvents = "auto";
    }
    const done = onFadeDone;
    onFadeDone = undefined;
    done?.(false);
  };

  const stopLoop = () => {
    if (!alive) return;
    alive = false;
    if (holdTimer !== undefined) {
      clearTimeout(holdTimer);
      holdTimer = undefined;
    }
    if (rafId !== 0) {
      cancelFrame(rafId);
      rafId = 0;
    }
    const resolveFull = onReachedFull;
    onReachedFull = undefined;
    resolveFull?.();
    const resolveHold = onHoldDone;
    onHoldDone = undefined;
    resolveHold?.();
    const resolveFade = onFadeDone;
    onFadeDone = undefined;
    resolveFade?.(false);
  };

  const tick = (now: number) => {
    if (!alive) return;
    const rawDt = Math.max(0, now - lastTime);
    lastTime = now;
    if (!failed) {
      // Allow large clock jumps (such as in fake-clock tests) to finish cleanly while
      // capping normal real-time frames to 50 ms so the spring stays stable.
      if (rawDt > 2000 && target === 1) {
        shown = 1;
        velocity = 0;
      } else {
        const dt = Math.min(50, rawDt) / 1000;
        velocity += (81 * (target - shown) - 18 * velocity) * dt;
        velocity = Math.min(velocity, 1000 / minimum);
        shown = Math.min(1, shown + velocity * dt);
        if (target === 1 && shown > 0.995) shown = 1;
      }
    }
    const eased = reducedMotion ? 1 : smoothstep(shown);
    reel1.setAttribute(
      "transform",
      `translate(0 ${(62 * (1 - eased)).toFixed(2)})`,
    );
    reel2.setAttribute(
      "transform",
      `translate(0 ${(-62 * (1 - eased)).toFixed(2)})`,
    );
    if (shown === 1 && reachedFullAt === undefined) {
      reachedFullAt = now;
      const done = onReachedFull;
      onReachedFull = undefined;
      done?.();
    }
    bar.style.transform = `scaleX(${shown.toFixed(4)})`;
    light.style.opacity = (
      0.3 * eased +
      0.5 *
        (reachedFullAt !== undefined
          ? smoothstep((now - reachedFullAt) / 500)
          : 0)
    ).toFixed(3);

    if (fadeStartAt !== undefined) {
      if (fadeCheck && !fadeCheck()) {
        cancelFade();
      } else {
        const u =
          fadeDuration > 0 ? clamp01((now - fadeStartAt) / fadeDuration) : 1;
        const opacity = 1 - easeInOut(u);
        root.style.opacity = opacity.toFixed(4);
        if (u >= 1) {
          fadeStartAt = undefined;
          fadeCheck = undefined;
          const done = onFadeDone;
          onFadeDone = undefined;
          stopLoop();
          root.remove();
          done?.(true);
          return;
        }
      }
    }
    rafId = scheduleFrame(tick);
  };

  rafId = scheduleFrame(tick);

  return {
    element: root,
    progress(value: number) {
      if (failed || !alive) return;
      target = Math.max(target, clamp01(value));
      line.setAttribute("aria-valuenow", String(Math.round(target * 100)));
    },
    async finish(onFadeStart?: () => void, canStartFade?: () => boolean) {
      if (failed || !alive) return false;
      this.progress(1);
      if (reachedFullAt === undefined) {
        await new Promise<void>((resolve) => {
          onReachedFull = resolve;
        });
      }
      if (failed || !alive) return false;
      const holdMs = reducedMotion ? 250 : 480;
      await new Promise<void>((resolve) => {
        onHoldDone = resolve;
        holdTimer = setTimeout(() => {
          holdTimer = undefined;
          onHoldDone = undefined;
          resolve();
        }, holdMs);
      });
      if (failed || !alive) return false;
      if (canStartFade && !canStartFade()) return false;
      onFadeStart?.();
      root.style.pointerEvents = "none";
      fadeDuration = reducedMotion ? 200 : 600;
      fadeCheck = canStartFade;
      fadeStartAt = nowMs();
      return await new Promise<boolean>((resolve) => {
        onFadeDone = resolve;
      });
    },
    abortFade() {
      cancelFade();
    },
    fail(retry?: () => void) {
      if (failed) return;
      failed = true;
      fadeStartAt = undefined;
      fadeCheck = undefined;
      stopLoop();
      if (!root.isConnected) page.body.append(root);
      root.style.opacity = "1";
      root.style.pointerEvents = "auto";
      root.classList.add("sl-failed");
      const message = page.createElement("p");
      message.textContent = "The game didn't load.";
      const button = page.createElement("button");
      button.type = "button";
      button.textContent = "Try again";
      button.addEventListener(
        "click",
        () => {
          if (retry) retry();
          else win?.location.reload();
        },
        { signal: listening.signal },
      );
      oops.replaceChildren(message, button);
    },
    close() {
      listening.abort();
      stopLoop();
      root.remove();
    },
  };
}
