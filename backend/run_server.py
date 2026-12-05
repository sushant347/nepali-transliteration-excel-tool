import os
import sys
from django.core.management import execute_from_command_line

if __name__ == "__main__":
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')
    # Run the server without autoreload to work safely inside a compiled executable
    execute_from_command_line(['manage.py', 'runserver', '127.0.0.1:8000', '--noreload'])