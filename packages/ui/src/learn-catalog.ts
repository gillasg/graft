// What Graft can do, in the user's words, for the Learn page. Each entry has an example that
// "Try it" puts in the ask box. Kept in step with the feature list: a new user-visible feature
// that someone would ask for gets an entry here in the same change.
import { summonShortcut } from "./platform.js";

export type LearnTopic = "browse" | "watch" | "sites" | "shortcuts";

export interface LearnItem {
  title: string;
  body: string;
  example: string;
  topic: LearnTopic;
}

export const LEARN_TOPICS: ReadonlyArray<readonly [LearnTopic | "all", string]> = [
  ["all", "All"],
  ["browse", "Browse"],
  ["watch", "Watch"],
  ["sites", "Sites"],
  ["shortcuts", "Shortcuts"],
];

export const LEARN_ITEMS: readonly LearnItem[] = [
  {
    topic: "browse",
    title: "Work in your own Chrome",
    body: "Graft uses your real tabs, signed in as you. No copy-pasting between apps.",
    example: "Find my unread LinkedIn messages and draft a short reply to each",
  },
  {
    topic: "browse",
    title: "Read a page into a table",
    body: "Results, listings and feeds come back as clean rows you can sort and compare.",
    example:
      "Search Amazon for noise-cancelling headphones and list the top 20 with price and rating",
  },
  {
    topic: "browse",
    title: "Read a whole site",
    body: "Every page of a docs site or blog, turned into one tidy Markdown file.",
    example: "Turn the Tailwind CSS docs into one Markdown file",
  },
  {
    topic: "browse",
    title: "Fill long forms",
    body: "Fifteen fields, dropdowns and date pickers filled in one go. It stops before anything is sent.",
    example: "Fill in the job application I have open using my resume",
  },
  {
    topic: "browse",
    title: "Research in the background",
    body: "Graft opens its own tabs out of your way and closes them when it's done.",
    example: "Compare the five most popular note-taking apps: price, offline support and sharing",
  },
  {
    topic: "browse",
    title: "Check hundreds of links",
    body: "A long list of sites sorted into live, parked, dead and signed-in only.",
    example: "Check these links and tell me which are dead: ",
  },
  {
    topic: "browse",
    title: "Find what you read before",
    body: "Your history, bookmarks and open tabs are searchable by what they were about.",
    example: "Find the article about rate limits I read last week",
  },
  {
    topic: "browse",
    title: "Ask several AIs at once",
    body: "ChatGPT, Gemini, Grok, Perplexity and Kimi in your own accounts, answers side by side.",
    example:
      "Ask ChatGPT, Gemini and Perplexity which laptop to buy for travel and compare their answers",
  },
  {
    topic: "browse",
    title: "Ask about a video",
    body: "Questions about a YouTube video, answered with the moment it happens.",
    example: "In the YouTube video I have open, when does he explain the formula?",
  },
  {
    topic: "browse",
    title: "Save images and files",
    body: "Every photo in a post or gallery saved to a folder, and files dropped into any uploader.",
    example: "Save every image from the Instagram post I have open",
  },
  {
    topic: "browse",
    title: "Fills in your details",
    body: "Name, address and other details go into forms from a profile kept on this computer; the AI never reads them. Anything missing, Graft asks you and can keep.",
    example: "Fill in the sign-up form I have open with my details",
  },
  {
    topic: "browse",
    title: "Make an image",
    body: "Any image model you have connected makes it, and the image is saved with the chat.",
    example: "Make a wide banner image for the page I have open",
  },
  {
    topic: "browse",
    title: "Turn a file into data",
    body: "An invoice, a PDF or a pasted page, turned into exact rows and fields.",
    example: "Turn the invoice I just downloaded into a table of line items with prices",
  },
  {
    topic: "watch",
    title: "Tell me when it changes",
    body: "Graft checks a page for you and only tells you about what's new.",
    example: "Tell me when a new apartment under $2,000 is listed on Zillow in Mission District",
  },
  {
    topic: "watch",
    title: "Run it every day",
    body: "A task on a schedule, in your browser, while you get on with your day.",
    example: "Every morning at 8, check my visa appointment portal and tell me if a slot opens",
  },
  {
    topic: "watch",
    title: "Pin an answer to Home",
    body: "A number you check often, kept current on Home.",
    example: "Pin my next flight's departure time to Home",
  },
  {
    topic: "watch",
    title: "Repeat a chore without AI",
    body: "Once Graft knows the steps, a routine runs them with no model calls at all.",
    example: "Fill in my timesheet every Friday at 5pm",
  },
  {
    topic: "watch",
    title: "Grab it the moment it opens",
    body: "Graft gets the page ready early and acts the second a slot, drop or sign-up opens.",
    example: "Book the 7am spin class the moment booking opens at 9:00 tomorrow",
  },
  {
    topic: "watch",
    title: "A table that fills itself",
    body: "Give it a list and the columns you want; Graft fills them from the web and keeps them current.",
    example:
      "Make a table of these startups with their latest funding round and refresh it every week: ",
  },
  {
    topic: "sites",
    title: "Gets faster on sites you use",
    body: "Graft learns a site's own data calls as it works, so the next time takes seconds.",
    example: "Get my last 50 Amazon orders as a table",
  },
  {
    topic: "sites",
    title: "Make a one-tap ability",
    body: "Describe it once and Graft builds and tests an ability you can run any time.",
    example: "Make me a 'prescription ready?' check for my pharmacy",
  },
  {
    topic: "sites",
    title: "Show it once",
    body: "Do a task by hand while Graft watches, then let it do the rest.",
    example: "Watch me file one expense report, then file the other nine",
  },
  {
    topic: "sites",
    title: "Signs in for you",
    body: "Your password manager fills the form, codes included. Graft never sees the password.",
    example: "Sign in to my electricity account and download the latest bill",
  },
  {
    topic: "sites",
    title: "Switch accounts safely",
    body: "graft session detach saves a site's sign-in to a private file, then signs Chrome out of it so another account can sign in.",
    example: "Show me how to save my GitHub sign-in and switch to my work account",
  },
  {
    topic: "sites",
    title: "Find a site's hidden API",
    body: "The data a page loads, found and replayed with new values.",
    example:
      "Find the API behind Google Flights and get prices to Tokyo for every weekend in March",
  },
  {
    topic: "sites",
    title: "Ask several shops at once",
    body: "One question to the sites Graft knows, one answer showing where each part came from.",
    example: "Which of Amazon, Flipkart and Croma has the Sony WH-1000XM5 cheapest right now?",
  },
  {
    topic: "sites",
    title: "Use a site from your other apps",
    body: "Any site Graft knows can become an API or an MCP server that other tools call, signed in as you.",
    example: "Turn Goodreads into an MCP server I can use from Claude Desktop",
  },
  {
    topic: "shortcuts",
    title: "Call Graft on any page",
    body: `${summonShortcut} opens Graft with the page you're on as context.`,
    example: "Summarise the page I have open in five bullets",
  },
  {
    topic: "shortcuts",
    title: "Ask from the address bar",
    body: "Type graft, a space and your task in Chrome's address bar. It starts on the tab you're on.",
    example: "Summarise the reviews on this page",
  },
  {
    topic: "shortcuts",
    title: "Select, then ask",
    body: "Select text, a code block or an image and Graft offers the next step: summarise, translate, rewrite, copy code or search the image.",
    example: "Translate the paragraph I selected into Spanish",
  },
  {
    topic: "shortcuts",
    title: "Handle it with Graft",
    body: "An opt-in button on Gmail, Slack and X starts a chat about the email, thread or post. Turn it on in Settings.",
    example: "Draft a polite reply to the email I have open",
  },
  {
    topic: "shortcuts",
    title: "Projects, branches and cost",
    body: "Group chats into projects, branch a chat from any answer to try another way, and see what each chat cost under the ask box.",
    example: "Start a project for my apartment search and keep these chats in it",
  },
  {
    topic: "shortcuts",
    title: "Choose what Graft may do",
    body: "Read-only, Guard or Full access, from the chip under the ask box. Before it sends anything you didn't describe, it shows the exact draft for you to approve.",
    example: "Read my inbox and tell me what needs a reply, without changing anything",
  },
  {
    topic: "shortcuts",
    title: "Change how a site looks",
    body: "Hide what you never use or add what's missing, and it stays that way.",
    example: "Hide Shorts on YouTube",
  },
  {
    topic: "shortcuts",
    title: "Clear the clutter",
    body: "Cookie banners, newsletter pop-ups and overlays, gone in one step.",
    example: "Open the New York Times homepage and clear every pop-up",
  },
  {
    topic: "shortcuts",
    title: "Change how Graft works",
    body: "Ask in chat to change its tab view, cursor or tab groups, and it sticks.",
    example: "From now on, show the agent's tabs in split view next to the chat",
  },
  {
    topic: "shortcuts",
    title: "Record what it does",
    body: "A clean video of the run, with no Graft controls in the shot.",
    example:
      "Book a table for two on OpenTable and record it as a video, stopping before you confirm",
  },
  {
    topic: "shortcuts",
    title: "Use it from the terminal",
    body: "graft run starts a chat from any shell; coding agents use it too.",
    example: "Find my last Uber receipt",
  },
  {
    topic: "shortcuts",
    title: "Use Graft from other agents",
    body: "graft mcp gives Claude Code, Codex or any MCP client Graft's own browser tools, or a whole task.",
    example: "Show me how to add Graft to my coding agent as an MCP server",
  },
  {
    topic: "shortcuts",
    title: "Open files and diffs it wrote",
    body: "Click a file or diff in chat: it opens in one Viewer tab, with preview, line jump and recent files.",
    example: "Write a CSV of my last 10 Amazon orders, then link it so I can open it",
  },
];
