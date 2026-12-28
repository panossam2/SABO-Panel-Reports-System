SABO PANEL REPORTS SYSTEM
=========================

Technicians report panel changes and problems from their phone, with photos.
Engineers receive them, approve them and follow projects, tasks and materials.

The app runs on one Windows PC, which must stay on. Reports and photos are
saved in that PC's OneDrive, in the folder "SABO Panel Reports System".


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

IF SOMETHING GOES WRONG
  - After a PC restart: double-click start.bat again.
  - You forgot your own password: close the window, double-click new-code.bat.
  - Someone else forgot theirs: an engineer gives them a temporary password
    in "Άτομα".
  - No notifications: "Άτομα" shows who has them on.
  - Deleted reports are not lost: they move to the OneDrive folder
    "Διαγραμμένες".
  - Do not rename, move or edit the OneDrive files while the app runs.
