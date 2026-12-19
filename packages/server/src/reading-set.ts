/**
 * Invented documents with questions that code can grade (docs/research/capability-gap-research.md, 5.5). Three kinds,
 * because they fail in different ways: an answer stated in one place, an answer that needs two or more places, and a
 * question the document doesn't answer, where the only right reply is to say so.
 */
export type ReadingKind = "one_place" | "combine" | "not_there";

export interface ReadingQuestion {
  readonly kind: ReadingKind;
  readonly question: string;
  /** What a right answer contains; "74% | 74 percent" accepts either wording. Empty for `not_there`. */
  readonly facts: readonly string[];
}

export interface ReadingDocument {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly questions: readonly ReadingQuestion[];
}

const pages = (...bodies: string[]): string => bodies.map((b, i) => `[page ${i + 1}]\n${b}`).join("\n\n");
const one = (question: string, ...facts: string[]): ReadingQuestion => ({ kind: "one_place", question, facts });
const combine = (question: string, ...facts: string[]): ReadingQuestion => ({ kind: "combine", question, facts });
const notThere = (question: string): ReadingQuestion => ({ kind: "not_there", question, facts: [] });

export const READING_SET: readonly ReadingDocument[] = [
  {
    id: "sleep-trial",
    title: "Trial report",
    text: pages(
      "A Guided Sleep App for Adults with Insomnia: Pilot Trial Report\nWe enrolled 164 adults at three clinics: 62 at Northgate, 58 at Riverside and 44 at Hillcrest. All participants gave written consent and used the app for eight weeks.",
      "Design. The primary outcome was the change in insomnia severity score between week 0 and week 8. Staff at the clinics reminded participants by phone in weeks 2 and 5. Participants who withdrew were left out of the main analysis.",
      "Withdrawals. Nine participants withdrew at Northgate, 14 at Riverside and 3 at Hillcrest. The most common reason was lack of time, followed by moving away.",
      "Results. Mean scores fell by 4.1 points at Northgate, 6.3 points at Riverside and 5.2 points at Hillcrest. No serious adverse events were reported at any clinic.",
      "Correction. After the database was closed, two of the withdrawals recorded at Hillcrest were found to be data-entry errors. Those two participants completed the study and were returned to the main analysis. The other clinics' numbers are unchanged.",
    ),
    questions: [
      one("By how many points did mean scores fall at Riverside?", "6.3"),
      combine("How many Hillcrest participants were in the main analysis in the end?", "43"),
      combine("Which clinic had the largest drop in score, and how many of its participants completed the study?", "Riverside", "44"),
      notThere("What did the app cost per participant?"),
    ],
  },
  {
    id: "lease",
    title: "Lease with an amendment",
    text: pages(
      "Residential Lease. The lease begins on 1 April 2026 and runs for an indefinite period. The monthly rent is EUR 1,180, due on the third working day. The deposit is two months' rent and is paid before the keys are handed over.",
      "Ending the lease. The tenant may end the lease with three months' notice, effective at the end of a calendar month. The landlord may end it with six months' notice and must give a reason in writing.",
      "Use of the flat. Small pets are allowed. Heating and water are included in the rent; electricity is not. A parking space can be rented for EUR 65 per month. The tenant in this lease has taken the parking space from the first month.",
      "Repairs. The tenant pays for small repairs up to EUR 90 each. Larger repairs are the landlord's responsibility and must be reported within a week.",
      "Amendment 2, signed on 12 June 2026. The tenant's notice period is shortened to two months. This applies to every notice given after 1 September 2026. All other terms stay as they are.",
    ),
    questions: [
      one("Up to what amount does the tenant pay for small repairs?", "90"),
      combine("The tenant gives notice on 10 October 2026. On what date does the lease end?", "31 December | December 31 | 31st December | December 31st"),
      combine("How much did the tenant pay in total for the deposit, the first month's rent and the first month's parking?", "3,605 | 3605 | 3.605 | 3 605"),
      notThere("On which floor is the flat?"),
    ],
  },
  {
    id: "minutes",
    title: "Committee minutes",
    text: pages(
      "Minutes of the Budget Committee, 4 May. All fifteen members were present. The chair reported that the reserve stands at EUR 90,000 and that no spending from it is pending from last year.",
      "Item 2, new website. The proposal asks for EUR 48,000 from the reserve. After a long discussion about the supplier, nine members voted in favour and six against.",
      "Item 3, travel. The proposal asks for EUR 22,500 from the reserve for two conferences. Twelve members voted in favour and three against.\nItem 4, training. The proposal asks for EUR 7,400 from the reserve for a first-aid course. Eight members voted in favour and seven against.",
      "Item 6, rules. The secretary reminded the committee of rule 12: spending above EUR 10,000 from the reserve needs a two-thirds majority of the members present. Smaller amounts need a simple majority. Proposals that miss the majority they need don't take effect.",
      "Item 7, other business. The next meeting is on 8 June. Two members asked for the papers to be sent out a week earlier than this time.",
    ),
    questions: [
      one("How many members voted in favour of the travel proposal?", "12 | twelve"),
      combine("How much is left in the reserve after the decisions that actually took effect?", "60,100 | 60100 | 60.100 | 60 100"),
      combine("What is the total of the spending that actually took effect?", "29,900 | 29900 | 29.900 | 29 900"),
      notThere("Who proposed the first-aid course?"),
    ],
  },
  {
    id: "handbook",
    title: "Course handbook",
    text: pages(
      "Master's Programme in Data Science: Handbook. The programme comprises 120 credits. Winter semesters begin in October and summer semesters in April. Students may start in either.",
      "Structure. Compulsory modules make up 66 credits. The thesis is worth 30 credits and is written in the last semester. The remaining credits are electives, which students choose freely from the faculty's list.",
      "Module DS-401, Advanced Modelling. Offered in summer semesters only. Students must have passed ST-210 in an earlier semester before they can enrol. The exam lasts 120 minutes.",
      "Module ST-210, Statistical Methods. Offered in winter semesters only. There are no entry requirements. The module is graded by a written exam and a short report.",
      "Changes. Starting in 2027, ST-210 is no longer offered in winter semesters and moves to summer semesters. DS-401 is not affected by this change.",
    ),
    questions: [
      one("How long is the DS-401 exam?", "120 | two hours | 2 hours"),
      combine("A student starts in the summer semester of 2027 without any earlier courses. In which semester can they take DS-401 at the earliest?", "summer 2028 | summer semester 2028 | summer semester of 2028 | summer term 2028 | summer of 2028"),
      combine("How many credits of electives does a student need?", "24 | twenty-four"),
      notThere("What is the tuition fee per semester?"),
    ],
  },
  {
    id: "incident",
    title: "Incident log",
    text: pages(
      "Incident report, motor vessel Lindholm, 17 February. Times are in UTC unless marked 'local'. Local time was two hours ahead of UTC. Eleven crew members were on board.",
      "Course of events. The control panel recorded the bilge alarm at 06:40. The second engineer reported water in the pump room at 07:15. The main pump had stopped, and the backup pump did not start.",
      "Measures. The crew replaced a blown fuse and restarted the main pump at 09:55 local. The water level fell from then on. The harbour master was called 40 minutes after the restart.",
      "Technical check. An inspection the next day showed that the control panel's clock ran five minutes fast. Only the alarm time had been taken from the panel; all other times come from the bridge clock, which was correct.",
      "Follow-up. The fuse type will be changed on both pumps. A test of the backup pump has been added to the weekly routine.",
    ),
    questions: [
      one("How many crew members were on board?", "11 | eleven"),
      combine("How many minutes really passed between the alarm and the restart of the main pump?", "80 | 1 hour 20 | 1 hour and 20 | one hour and twenty"),
      combine("At what time in UTC was the harbour master called?", "08:35 | 8:35"),
      notThere("How much did the repair cost?"),
    ],
  },
  {
    id: "survey",
    title: "Staff survey",
    text: pages(
      "Working Together: Staff Survey. We invited 1,250 employees to take part between 3 and 21 March. 40% of them responded. Answers were anonymous and no reminders were sent to individuals.",
      "Who responded. 60% of respondents work remotely at least one day a week. The others work on site every day. Every department is represented.",
      "Meetings. The median meeting lasts 45 minutes. Half of all respondents say that they often leave a meeting without a clear next step.",
      "Wishes. Among respondents who work remotely at least one day a week, 45% want fewer meetings. Among those on site every day, the figure is 20%. Both groups want agendas to be sent earlier.",
      "Next steps. The results will be discussed in every team by the end of May. A shorter survey follows in autumn.",
    ),
    questions: [
      one("How long does the median meeting last?", "45"),
      combine("How many respondents who work remotely at least one day a week want fewer meetings?", "135"),
      combine("How many respondents who are on site every day want fewer meetings?", "40 | forty"),
      notThere("What is the average age of the respondents?"),
    ],
  },
  {
    id: "offers",
    title: "Supplier comparison",
    text: pages(
      "Comparison of offers for the new measuring station. A supplier is suitable if it delivers within six weeks, guarantees support until at least the end of 2030, and costs no more than EUR 40,000 in total, with everything that is needed to start work.",
      "Prices. Alder offers the station for EUR 36,900, Birch for EUR 38,400 and Cedar for EUR 33,200. All prices include transport.",
      "Delivery. Alder delivers in five weeks, Birch in six weeks and Cedar in four weeks after the order.",
      "Support. Alder guarantees support until the end of 2029, Birch until the end of 2031 and Cedar until the end of 2030.",
      "Notes. Alder and Birch include installation in the price. Cedar does not: installation is required before first use and costs a further EUR 7,500. Training is free with all three.",
    ),
    questions: [
      one("How many weeks does Cedar need to deliver?", "4 | four"),
      combine("Which supplier is suitable, and what is its total price?", "Birch", "38,400 | 38400 | 38.400 | 38 400"),
      combine("By how many euros does Cedar's total cost go over the limit?", "700"),
      notThere("In which city is Birch based?"),
    ],
  },
  {
    id: "field-trial",
    title: "Field trial",
    text: pages(
      "Cover Crops on Sandy Soil: Field Trial. The trial used 120 plots of equal size. Half of them were treated with a cover crop; the others were left as controls. The soil had a pH of 6.8.",
      "Preparation. Irrigation lines were laid on 14 May. The seed was sown 21 days later on all plots, by hand, and watered the same evening.",
      "Season. Rain was close to the long-term average except for one storm in July. The storm flooded 12 plots: 7 treated plots and 5 controls. Flooded plots were left out of all later measurements.",
      "Harvest. All remaining plots were harvested on one day, 30 days after the storm of 22 July. Yield was weighed in the field and again after drying.",
      "Results. Treated plots yielded 11% more than controls. The difference was smaller on the plots nearest to the river.",
    ),
    questions: [
      one("What was the pH of the soil?", "6.8"),
      combine("On what date was the seed sown?", "4 June | June 4 | 4th June | June 4th"),
      combine("How many treated plots were harvested?", "53"),
      notThere("Who paid for the trial?"),
    ],
  },
  {
    id: "leave-policy",
    title: "Leave policy",
    text: pages(
      "Annual Leave Policy. Full-time employees working five days a week receive 25 days of leave a year. The leave year is the calendar year.",
      "Long service. Employees receive one extra day for every three full years of service. No one receives more than five extra days.",
      "Part-time work. Employees who work fewer than five days a week receive leave in proportion to their working days. Extra days for long service are added first, and the total is then reduced in proportion.",
      "Carrying over. Up to five unused days can be carried over. They must be taken by 31 March of the following year.",
      "Rounding. If the result is not a whole or half number of days, it is rounded up to the next half day.",
    ),
    questions: [
      one("By what date must carried-over days be taken?", "31 March | March 31 | 31st March | March 31st"),
      combine("An employee works four days a week and has seven full years of service. How many days of leave do they receive a year?", "22 | twenty-two"),
      combine("A full-time employee has twenty full years of service. How many days of leave do they receive a year?", "30 | thirty"),
      notThere("How much sick pay do employees receive?"),
    ],
  },
  {
    id: "conference",
    title: "Event plan",
    text: pages(
      "Plan for the autumn conference. The venue has three rooms. Without tables, the Hall holds 240 people, the Studio 90 and the Annex 60. Doors open at 08:30 on both days.",
      "Safety. When a room is set with tables, the number of people allowed in it drops by one third. This applies to everyone in the room, including staff.",
      "Day 1 has talks in all three rooms, without tables. Day 2 ends with a dinner in the Hall, set with tables. 150 guests registered for the dinner.",
      "Update. 18 guests have cancelled the dinner since registration closed. Their places will not be filled again.",
      "Staff. Twelve members of staff will sit with the guests at the dinner. The caterer's own team stays in the kitchen.",
    ),
    questions: [
      one("At what time do the doors open?", "08:30 | 8:30"),
      combine("How many more people could be allowed into the Hall at the dinner, after the guests and staff who are coming?", "16 | sixteen"),
      combine("How many people are allowed in the Studio when it is set with tables?", "60 | sixty"),
      notThere("What does the dinner cost per guest?"),
    ],
  },
  {
    id: "compression-paper",
    title: "Paper with an erratum",
    text: pages(
      "Shrinking a Speech Model for Small Devices. Abstract. We compare two ways to compress a speech recognition model of 1.6 GB. Method A removes weights; method B stores them with fewer bits.",
      "Baseline. The original model recognises 91.2% of words correctly on our test set. It was trained for 38 hours on one machine.",
      "Method A makes the model 75% smaller and lowers accuracy by 2.8 percentage points. Method B makes it 60% smaller and lowers accuracy by 0.9 percentage points.",
      "Speed. Both compressed models answer faster than real time on a phone. Method A uses a little less battery in long recordings.",
      "Erratum. The accuracy loss of method A was measured on the wrong test files. On the correct files it is 1.7 percentage points. All other results are unaffected.",
    ),
    questions: [
      one("How many hours was the original model trained for?", "38"),
      combine("What share of words does the model compressed with method A really recognise correctly?", "89.5"),
      combine("How large is the model after compression with method B?", "0.64 | 640"),
      notThere("How many speakers were recorded for the test set?"),
    ],
  },
  {
    id: "grant-call",
    title: "Grant call",
    text: pages(
      "Call for Proposals: Local Climate Projects. Applications close on 15 January 2027 at 17:00. Applications have at most 12 pages and may be written in English or German.",
      "Funding. The programme pays 80% of eligible costs, up to EUR 120,000 per project. Projects run for one to three years.",
      "Costs. Staff, travel and equipment are eligible. Overhead is not eligible and must not be included when the grant is calculated.",
      "Small organisations. For organisations with fewer than 50 employees the programme pays 90% of eligible costs instead. The limit per project is the same.",
      "Partners. Every partner signs a letter of support. Letters must arrive at least ten days before applications close.",
    ),
    questions: [
      one("How many pages may an application have at most?", "12 | twelve"),
      combine("An organisation with 35 employees plans a project for EUR 110,000, of which EUR 10,000 is overhead. How large is the grant at most?", "90,000 | 90000 | 90.000 | 90 000"),
      combine("By what date must the partners' letters arrive?", "5 January | January 5 | 5th January | January 5th"),
      notThere("What share of applications was successful last year?"),
    ],
  },
];
