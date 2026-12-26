import sys

try:
    import tkinter as tk
    from tkinter import filedialog
except ImportError:
    sys.exit('File dialogs require Tk. Paste the full path instead.')

try:
    root = tk.Tk()
    root.withdraw()
    try:
        if sys.argv[1] == 'directory':
            path = filedialog.askdirectory(parent=root, title='Choose emoji pack folder', mustexist=True)
        else:
            path = filedialog.askopenfilename(parent=root, title='Choose emoji pack ZIP', filetypes=[('ZIP archives', '*.zip')])
        if path:
            print(path)
    finally:
        root.destroy()
except tk.TclError:
    sys.exit('Cannot show the file dialog on this host. Paste the full path instead.')
