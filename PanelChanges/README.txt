SABO PANEL REPORTS SYSTEM
=========================

An app for the people who build and check electrical panels. Technicians and
quality control engineers use it on their phone to report what changed on a
panel. Engineers follow everything in one place, on the phone or the PC.
The app is in Greek.

WHAT IT DOES
  - Reports: a technician picks the project and panel, describes the change or
    problem and adds photos. If it needs approval, work on it stops until an
    engineer approves or rejects it, or, when a problem was chosen too, until
    that is solved. Until it is answered, the technician or an
    engineer can correct it.
  - Problems: the technician and the engineer write to each other on the
    report's page until the problem is solved.
  - Projects: each project has its panels and its engineers. Panels can be
    read from a Soft1 order in PDF. If a project is missing, the technician
    asks the engineers to open it.
  - Tasks: anyone can add a task from a list of categories, describe it, give
    it to one or more people and tick it off. Engineers can add the whole list
    of a panel at once.
  - Materials: a list of what is missing for each panel, until it arrives.
  - Chat: engineers and technicians write to everyone, with photos. Quality
    control writes to everyone except each other. Engineers also have a
    group chat of their own. Anyone deletes a message he sent, for everyone,
    and a conversation from his own list, but not the group chat.
  - Notifications: the phone shows new reports, answers, tasks and requests.
    The open app also shows them at the top, and a finished task makes a sound.
  - Feedback: anyone writes what to improve, at the end of their profile. Only
    the admin (the first engineer account) reads it in the app and is notified.
    Each one is also saved as a text file in the folder "Feedback" in OneDrive.
  - People: everyone has their own account, and an engineer approves each one.

HOW IT RUNS
  The app runs on one Windows PC, which must stay on. Reports and photos are
  saved in that PC's OneDrive, in the folder "SABO Panel Reports System".
  Its folder "Ιστορικό" has one text file per month with who did what and when,
  for reports, tasks, materials and projects. Chats are not written there.


1. START THE APP
  1. Install Node.js (LTS) from https://nodejs.org
  2. Unzip this folder to C:\PanelChanges, not inside OneDrive.
  3. Write your email in contact_email, in settings.txt.
  4. Double-click start.bat and keep its window open. It shows a setup code.
  5. Open http://localhost:3000 and create your account with the setup code.
     This first account is an engineer.
  6. In OneDrive, right-click "SABO Panel Reports System" and choose
     "Always keep on this device".

2. OPEN IT ON PHONES
  Ask your IT department first: this makes the app reachable from the internet.
  1. Install Tailscale on the PC from https://tailscale.com/download, sign in.
  2. Open Command Prompt as Administrator and run: tailscale funnel --bg 3000
  3. It prints an https address. Open that address on each phone.
  4. Add it to the home screen, open it from the icon and allow notifications.
     iPhone (iOS 16.4 or newer): Safari, Share, Add to Home Screen
     Android: Chrome, menu, Add to Home screen
  To switch it off: tailscale funnel reset

3. ADD PEOPLE AND PROJECTS
  - Each person presses "Νέος χρήστης" and signs up.
  - An engineer approves them in "Άτομα". Nobody gets in before that.
  - An engineer creates the projects and their panels in "Έργα".

UPDATE THE APP
  1. Close the app window.
  2. Copy the new files over C:\PanelChanges, except settings.txt.
     Never delete the "private" folder: it holds the sign-ins and chats.
  3. Double-click start.bat.

LET OTHERS TRY IT
  In GitHub Codespaces the sign-in page has buttons that let people in without
  a password, as "Τεχνικός Beta", "Ποιοτικός Έλεγχος Beta" or "Μελετητής Beta".
  They work in the same app, with the same projects and reports. They cannot
  change other accounts. On a PC the buttons are off, unless you add the line
  test_buttons = yes to settings.txt. Never switch them on where the app has real reports and
  can be reached from the internet.

IF SOMETHING GOES WRONG
  - After a PC restart: double-click start.bat again.
  - You forgot your own password: close the window, double-click new-code.bat.
  - Someone else forgot theirs: an engineer gives them a temporary password
    in "Άτομα".
  - No notifications: "Άτομα" shows who has them on.
  - Deleted reports are not lost: they move to the OneDrive folder
    "Διαγραμμένες".
  - Do not rename, move or edit the OneDrive files while the app runs.
